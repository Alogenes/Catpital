import { D, type Decimal, ZERO } from '@catpital/shared';
import { parseLosslessJson } from '../../../lib/losslessJson.js';
import { FEED_REQUEST_TIMEOUT_MS } from './polling.js';
import type { FeedOptions, FeedQuote, LiveFeed } from './types.js';

interface Subscriber {
  onQuote: (q: FeedQuote) => void;
  onError: (err: unknown) => void;
}

type SparkMeta = { regularMarketPrice?: string; regularMarketVolume?: string; regularMarketTime?: string };
type SparkResp = {
  spark?: { result?: Array<{ symbol: string; response?: Array<{ meta?: SparkMeta }> }> | null };
};

/** 一次请求最多带多少个代码（Yahoo spark 接口的上限是 20） */
const BATCH = 20;
/** 默认轮询间隔：所有 Yahoo 市场合起来每 15 秒只发一个请求 */
export const YAHOO_POLL_MS = 15_000;
/** 连续失败（含 429 限流）后的最长退避 */
const MAX_BACKOFF_MS = 5 * 60_000;

/**
 * Yahoo Finance 非官方 spark 接口（无需 key）：所有 Yahoo 市场共用一个轮询器，一个请求批量取全部代码，
 * 不会像每个市场各自轮询那样很快被 429 限流。失败后指数退避（15s → 5min），恢复后自动回到正常频率。
 * 适合美股 / 港股 / 西班牙（.MC）等代码；注意非美股多为交易所延时行情（如马德里 15 分钟）。
 */
export class YahooHub {
  private subs = new Map<string, Set<Subscriber>>();
  /** 各代码上一次的累计成交量（算增量用） */
  private cumVolume = new Map<string, Decimal>();
  private timer: NodeJS.Timeout | null = null;
  private inflight = false;
  /** 拉取过程中又有新代码加入：这一轮结束后马上再拉一次 */
  private again = false;
  private failures = 0;
  private backoffUntil = 0;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly intervalMs = YAHOO_POLL_MS,
  ) {}

  symbols() {
    return [...this.subs.keys()];
  }

  add(symbol: string, sub: Subscriber) {
    let set = this.subs.get(symbol);
    if (!set) {
      set = new Set();
      this.subs.set(symbol, set);
    }
    set.add(sub);
    if (!this.timer) {
      this.timer = setInterval(() => void this.poll(), this.intervalMs);
    }
    // 新代码立刻取一次，不用等下一轮
    void this.poll();
  }

  remove(symbol: string, sub: Subscriber) {
    const set = this.subs.get(symbol);
    if (!set) return;
    set.delete(sub);
    if (set.size > 0) return;
    this.subs.delete(symbol);
    this.cumVolume.delete(symbol);
    if (this.subs.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 拉一轮（测试里直接调用） */
  async poll() {
    if (this.inflight) {
      this.again = true;
      return;
    }
    if (this.subs.size === 0 || Date.now() < this.backoffUntil) return;
    this.inflight = true;
    try {
      const symbols = [...this.subs.keys()];
      for (let i = 0; i < symbols.length; i += BATCH) {
        await this.fetchBatch(symbols.slice(i, i + BATCH));
      }
      this.failures = 0;
      this.backoffUntil = 0;
    } catch (err) {
      this.failures += 1;
      this.backoffUntil = Date.now() + Math.min(this.intervalMs * 2 ** this.failures, MAX_BACKOFF_MS);
      for (const set of this.subs.values()) for (const s of set) s.onError(err);
    } finally {
      this.inflight = false;
    }
    if (this.again) {
      this.again = false;
      await this.poll();
    }
  }

  private async fetchBatch(symbols: string[]) {
    const url = `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${symbols.map(encodeURIComponent).join(',')}&range=1d&interval=1d`;
    const res = await this.fetchImpl(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; catpital/0.1)' },
      signal: AbortSignal.timeout(FEED_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`yahoo HTTP ${res.status}`);
    const body = parseLosslessJson<SparkResp>(await res.text());
    for (const r of body.spark?.result ?? []) {
      const meta = r.response?.[0]?.meta;
      const subs = this.subs.get(r.symbol);
      if (!meta?.regularMarketPrice || !subs) continue;
      let volume = ZERO;
      if (meta.regularMarketVolume) {
        const cum = D(meta.regularMarketVolume);
        const last = this.cumVolume.get(r.symbol);
        if (last && cum.gte(last)) volume = cum.minus(last);
        this.cumVolume.set(r.symbol, cum);
      }
      const ts = meta.regularMarketTime ? new Date(Number(meta.regularMarketTime) * 1000) : new Date();
      const quote: FeedQuote = { price: D(meta.regularMarketPrice), volume, ts };
      for (const s of subs) s.onQuote(quote);
    }
  }
}

let shared: YahooHub | null = null;
/** 全进程共用的 Yahoo 轮询器（Finnhub 美股也用它取参考价，合并在同一个请求里） */
export const sharedYahooHub = () => (shared ??= new YahooHub());

/** Yahoo 行情：所有 Yahoo 市场共用一个批量轮询器（见 YahooHub） */
export class YahooFeed implements LiveFeed {
  readonly key = 'yahoo';
  /** Yahoo 每 15 秒才更新一次：断流判定放宽到 2 分钟，偶尔一两次请求失败不会切到模拟行情 */
  readonly staleMs = 120_000;
  private sub: Subscriber | null = null;
  private readonly hub: YahooHub;

  constructor(
    private readonly opts: FeedOptions,
    hub?: YahooHub,
  ) {
    this.hub = hub ?? (opts.fetchImpl ? new YahooHub(opts.fetchImpl, opts.pollIntervalMs) : sharedYahooHub());
  }

  async start(onQuote: (q: FeedQuote) => void, onError: (err: unknown) => void) {
    if (this.sub) return;
    this.sub = { onQuote, onError };
    this.hub.add(this.opts.symbol, this.sub);
  }

  async stop() {
    if (!this.sub) return;
    this.hub.remove(this.opts.symbol, this.sub);
    this.sub = null;
  }
}
