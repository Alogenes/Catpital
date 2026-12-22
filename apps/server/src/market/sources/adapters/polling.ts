import { D, ZERO } from '@catpital/shared';
import { parseLosslessJson } from '../../../lib/losslessJson.js';
import type { FeedOptions, FeedQuote, LiveFeed } from './types.js';

/** 单次 HTTP 请求超时：外部接口卡住时不能拖住轮询（FallbackSource 会在断流后切到程序随机行情） */
export const FEED_REQUEST_TIMEOUT_MS = 5_000;

/** 轮询型适配器基类：子类只需实现 fetchQuote() */
abstract class PollingFeed implements LiveFeed {
  abstract readonly key: string;
  private timer: NodeJS.Timeout | null = null;
  protected readonly fetchImpl: typeof fetch;

  constructor(protected readonly opts: FeedOptions, private readonly defaultIntervalMs: number) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  protected abstract fetchQuote(): Promise<FeedQuote | null>;

  async start(onQuote: (q: FeedQuote) => void, onError: (err: unknown) => void) {
    const poll = async () => {
      try {
        const q = await this.fetchQuote();
        if (q) onQuote(q);
      } catch (err) {
        onError(err);
      }
    };
    await poll();
    this.timer = setInterval(poll, this.opts.pollIntervalMs ?? this.defaultIntervalMs);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  protected async getJson<T>(url: string): Promise<T> {
    const res = await this.fetchImpl(url, {
      headers: { 'User-Agent': 'catpital/0.1' },
      signal: AbortSignal.timeout(FEED_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${this.key} HTTP ${res.status}`);
    return parseLosslessJson<T>(await res.text());
  }
}

/**
 * AlphaVantage GLOBAL_QUOTE。免费额度很低（约 25 次/天），默认 1 小时轮询一次，
 * 建议仅用于低频展示型市场或付费 key 配合更短的 pollIntervalMs。
 */
export class AlphaVantageFeed extends PollingFeed {
  readonly key = 'alphavantage';

  constructor(opts: FeedOptions) {
    super(opts, 3_600_000);
    if (!opts.apiKey) throw new Error('AlphaVantage requires apiKey');
  }

  protected async fetchQuote(): Promise<FeedQuote | null> {
    const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(this.opts.symbol)}&apikey=${this.opts.apiKey}`;
    const body = await this.getJson<{ 'Global Quote'?: Record<string, string> }>(url);
    const q = body['Global Quote'];
    const price = q?.['05. price'];
    if (!price) return null;
    return { price: D(price), volume: ZERO, ts: new Date() };
  }
}
