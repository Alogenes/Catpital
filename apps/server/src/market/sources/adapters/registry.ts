import { BinanceFeed } from './binance.js';
import { FinnhubFeed } from './finnhub.js';
import { AlphaVantageFeed } from './polling.js';
import { YahooFeed, sharedYahooHub } from './yahoo.js';
import type { FeedOptions, LiveFeed } from './types.js';

type FeedFactory = (opts: FeedOptions) => LiveFeed;

const factories = new Map<string, FeedFactory>([
  ['binance', (o) => new BinanceFeed(o)],
  [
    'finnhub',
    (o) => {
      const apiKey = o.apiKey ?? process.env.FINNHUB_API_KEY;
      // 没配 FINNHUB_API_KEY 时，美股代码（不带交易所前缀，如 NVDA）退回 Yahoo，同一个代码两边通用；
      // 外汇（OANDA:EUR_USD）没有对应关系，仍然报错走降级行情
      const isStock = !o.symbol.includes(':');
      if (!apiKey && isStock) return new YahooFeed(o);
      return new FinnhubFeed({ ...o, apiKey }, undefined, isStock ? sharedYahooHub() : undefined);
    },
  ],
  ['yahoo', (o) => new YahooFeed(o)],
  ['alphavantage', (o) => new AlphaVantageFeed({ ...o, apiKey: o.apiKey ?? process.env.ALPHAVANTAGE_API_KEY })],
]);

/** 扩展点：注册自定义适配器（如券商私有 API） */
export function registerFeed(key: string, factory: FeedFactory) {
  factories.set(key, factory);
}

export function createFeed(key: string, opts: FeedOptions): LiveFeed {
  const factory = factories.get(key);
  if (!factory) throw new Error(`Unknown live feed adapter: ${key}`);
  return factory(opts);
}
