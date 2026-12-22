import { D, type Decimal, ZERO } from '@catpital/shared';
import WebSocket from 'ws';
import { parseLosslessJson } from '../../../lib/losslessJson.js';
import type { FeedOptions, FeedQuote, LiveFeed } from './types.js';

type FinnhubMsg =
  | { type: 'trade'; data: Array<{ p: string; v?: string; t: string; s: string }> }
  | { type: 'ping' }
  | { type: 'error'; msg?: string };

interface Subscriber {
  onQuote: (q: FeedQuote) => void;
  onError: (err: unknown) => void;
}

/** 只需要 ws 的这几个成员，测试里可以换成假的 */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export type SocketFactory = (url: string) => SocketLike;

const OPEN = 1;

/**
 * 一个 API key 一条 WebSocket：Finnhub 免费 key 同一时间只允许一条连接，
 * 多个市场（EUR/USD、NVDA、AMD……）共用这条连接，各自 subscribe 自己的代码，收到的成交按代码分发。
 * 断线后指数退避重连（1s → 30s），重连成功后把所有代码重新订阅一遍。
 */
export class FinnhubHub {
  private ws: SocketLike | null = null;
  private subs = new Map<string, Set<Subscriber>>();
  private retryMs = 1000;
  private timer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly socketFactory: SocketFactory = (url) => new WebSocket(url) as unknown as SocketLike,
  ) {}

  /** 当前订阅的代码（测试 / 排查用） */
  symbols() {
    return [...this.subs.keys()];
  }

  add(symbol: string, sub: Subscriber) {
    let set = this.subs.get(symbol);
    if (!set) {
      set = new Set();
      this.subs.set(symbol, set);
      if (this.ws?.readyState === OPEN) this.send({ type: 'subscribe', symbol });
    }
    set.add(sub);
    if (!this.ws && !this.timer) this.connect();
  }

  remove(symbol: string, sub: Subscriber) {
    const set = this.subs.get(symbol);
    if (!set) return;
    set.delete(sub);
    if (set.size > 0) return;
    this.subs.delete(symbol);
    if (this.ws?.readyState === OPEN) this.send({ type: 'unsubscribe', symbol });
    if (this.subs.size === 0) this.shutdown();
  }

  private send(msg: object) {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch (err) {
      this.broadcastError(err);
    }
  }

  private broadcastError(err: unknown) {
    for (const set of this.subs.values()) for (const s of set) s.onError(err);
  }

  private connect() {
    this.timer = null;
    if (this.subs.size === 0) return;
    const ws = this.socketFactory(`wss://ws.finnhub.io?token=${encodeURIComponent(this.apiKey)}`);
    this.ws = ws;
    this.connectTimer = setTimeout(() => {
      if (ws.readyState !== OPEN) {
        this.broadcastError(new Error('finnhub connect timeout'));
        ws.close();
      }
    }, 5_000);
    ws.onopen = () => {
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.retryMs = 1000;
      for (const symbol of this.subs.keys()) this.send({ type: 'subscribe', symbol });
    };
    ws.onmessage = (ev) => {
      try {
        const msg = parseLosslessJson<FinnhubMsg>(String(ev.data));
        if (msg.type === 'error') return this.broadcastError(new Error(`finnhub: ${msg.msg ?? 'unknown error'}`));
        if (msg.type !== 'trade') return;
        // 一条消息可能打包多个代码的多笔成交：按代码分组，价格取各自最新一笔，成交量累加
        const bySymbol = new Map<string, { price: string; ts: string; volume: Decimal }>();
        for (const d of msg.data) {
          if (!this.subs.has(d.s)) continue;
          const prev = bySymbol.get(d.s);
          const volume = (prev?.volume ?? ZERO).plus(d.v ? D(d.v) : ZERO);
          bySymbol.set(d.s, { price: d.p, ts: d.t, volume });
        }
        for (const [symbol, q] of bySymbol) {
          const quote: FeedQuote = { price: D(q.price), volume: q.volume, ts: new Date(Number(q.ts)) };
          for (const s of this.subs.get(symbol) ?? []) s.onQuote(quote);
        }
      } catch (err) {
        this.broadcastError(err);
      }
    };
    ws.onerror = (ev) => this.broadcastError(ev);
    ws.onclose = () => {
      // 已经被关掉 / 换掉的旧连接：不再触发重连，否则会多出第二条连接
      if (this.ws !== ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.ws = null;
      if (this.subs.size === 0) return;
      this.timer = setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    };
  }

  private shutdown() {
    if (this.timer) clearTimeout(this.timer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}

const hubs = new Map<string, FinnhubHub>();
function sharedHub(apiKey: string) {
  let hub = hubs.get(apiKey);
  if (!hub) {
    hub = new FinnhubHub(apiKey);
    hubs.set(apiKey, hub);
  }
  return hub;
}

/**
 * Finnhub 实时成交（免费 key 即可）：外汇用 OANDA:EUR_USD 这类代码（约每秒一笔，v 恒为 0），美股直接用 NVDA、AMD。
 * 数字经无损解析保留原文字符串。所有 Finnhub 市场共用同一条连接（见 FinnhubHub）。
 */
export class FinnhubFeed implements LiveFeed {
  readonly key = 'finnhub';
  private sub: Subscriber | null = null;
  private readonly hub: FinnhubHub;

  constructor(
    private readonly opts: FeedOptions,
    hub?: FinnhubHub,
  ) {
    if (!opts.apiKey && !hub) throw new Error('Finnhub requires apiKey (FINNHUB_API_KEY)');
    this.hub = hub ?? sharedHub(opts.apiKey!);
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
