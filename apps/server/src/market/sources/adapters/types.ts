import type { Decimal } from '@catpital/shared';

export interface FeedQuote {
  price: Decimal;
  /** 自上次回调以来的成交量增量；无法获取时为 0 */
  volume: Decimal;
  ts: Date;
  /**
   * 来自备用源的正式交易时段价格（如美股的 Yahoo 价）：休市时用它显示收盘价；
   * 开市时只有成交时间比主源更新才会被采用。
   */
  reference?: boolean;
}

/**
 * 外部行情适配器标准接口。新增数据源只需实现本接口并在 registry 中注册，
 * 引擎、风控、K 线聚合无需任何改动。
 */
export interface LiveFeed {
  readonly key: string;
  /** 多久没有新报价算断流（FallbackSource 据此切到模拟行情）；不填用默认 20 秒。轮询慢的源应调大 */
  readonly staleMs?: number;
  /** 启动 / 开盘后多久还没有第一笔报价就降级；不填用默认 5 秒 */
  readonly startupTimeoutMs?: number;
  start(onQuote: (q: FeedQuote) => void, onError: (err: unknown) => void): Promise<void>;
  stop(): Promise<void>;
}

export interface FeedOptions {
  symbol: string;
  /** 轮询型适配器的轮询间隔 */
  pollIntervalMs?: number;
  apiKey?: string;
  /** 注入 fetch / WebSocket，便于测试 */
  fetchImpl?: typeof fetch;
}
