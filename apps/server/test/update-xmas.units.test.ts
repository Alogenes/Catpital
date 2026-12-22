/**
 * 圣诞大更新的单元测试：节假日休市、行情源共用连接 / 批量轮询、开盘宽限、
 * 程序行情的新随机模型（市况 / 随机波动率 / 自激跳跃 / 插针）、任务进度计算。
 */
import { D, ONE, XMAS_QUESTS, ZERO, giftState, questPhase } from '@catpital/shared';
import { Prisma } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecimalRng } from '../src/lib/random.js';
import { isMarketOpen } from '../src/lib/tradingHours.js';
import { fetchYahooHistory } from '../src/market/candles/history.js';
import { FallbackSource } from '../src/market/sources/FallbackSource.js';
import { LiveSource } from '../src/market/sources/LiveSource.js';
import { type ProceduralParams, ProceduralSource } from '../src/market/sources/ProceduralSource.js';
import { FinnhubFeed, FinnhubHub, type SocketLike } from '../src/market/sources/adapters/finnhub.js';
import type { FeedQuote, LiveFeed } from '../src/market/sources/adapters/types.js';
import { YahooFeed, YahooHub } from '../src/market/sources/adapters/yahoo.js';
import { type DynamicsConfig, dynamicsSchema, parseDynamics } from '../src/market/sources/dynamics.js';
import { type QuestOrderRow, type QuestPositionRow, evaluate } from '../src/quests/questService.js';
import { marketSeedSchema } from '../src/seed/seedMarkets.js';

const seedMarkets = JSON.parse(readFileSync(new URL('../prisma/seed/markets.json', import.meta.url), 'utf8')) as unknown[];

// ---------------------------------------------------------------------------
describe('isMarketOpen: holidays and early closes', () => {
  const nyse = {
    timezone: 'America/New_York',
    sessions: [{ days: [1, 2, 3, 4, 5], open: '09:30', close: '16:00' }],
    holidays: ['2026-12-25'],
    earlyCloses: { '2026-12-24': '13:00' },
  };

  it('closes all day on a holiday that falls on a weekday', () => {
    expect(isMarketOpen(nyse, new Date('2026-12-23T15:00:00Z'))).toBe(true); // 周三 10:00 ET
    expect(isMarketOpen(nyse, new Date('2026-12-25T15:00:00Z'))).toBe(false); // 圣诞节（周五）
  });

  it('closes early on half days', () => {
    expect(isMarketOpen(nyse, new Date('2026-12-24T17:59:00Z'))).toBe(true); // 12:59 ET
    expect(isMarketOpen(nyse, new Date('2026-12-24T18:00:00Z'))).toBe(false); // 13:00 ET 提前收盘
  });

  it('uses the exchange-local date, not UTC', () => {
    // 马德里 12-25 00:30 = UTC 12-24 23:30：按当地日期算是圣诞节
    const bme = { timezone: 'Europe/Madrid', sessions: [{ days: [1, 2, 3, 4, 5], open: '00:00', close: '23:59' }], holidays: ['2026-12-25'] };
    expect(isMarketOpen(bme, new Date('2026-12-24T23:30:00Z'))).toBe(false);
    expect(isMarketOpen(bme, new Date('2026-12-24T22:30:00Z'))).toBe(true);
  });

  it('seeded live stock markets are closed on Christmas and open on a normal Monday session', () => {
    const seeds = seedMarkets.map((m) => marketSeedSchema.parse(m));
    const byCode = new Map(seeds.map((m) => [m.code, m]));
    for (const code of ['NVDA', 'AMD', 'INTC', 'SAN', 'BBVA', 'ITX', 'IBE', 'TEF']) {
      const m = byCode.get(code)!;
      expect(m, code).toBeTruthy();
      expect(m.dataSource).toBe('LIVE_API');
      expect(isMarketOpen(m.tradingHours, new Date('2026-12-25T15:00:00Z')), code).toBe(false);
      // 默认不进前 5 个（行情栏默认只显示排序最前的 5 个）
      expect(m.sortOrder).toBeGreaterThan(5);
    }
    expect(isMarketOpen(byCode.get('NVDA')!.tradingHours, new Date('2026-12-21T15:00:00Z'))).toBe(true); // 周一 10:00 ET
    expect(isMarketOpen(byCode.get('SAN')!.tradingHours, new Date('2026-12-21T10:00:00Z'))).toBe(true); // 周一 11:00 马德里
    expect(isMarketOpen(byCode.get('SAN')!.tradingHours, new Date('2026-12-21T08:05:00Z'))).toBe(false); // 09:05：延时行情还没到
    expect(isMarketOpen(byCode.get('EURUSD')!.tradingHours, new Date('2026-12-25T15:00:00Z'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
/** 假的 WebSocket：记录发出的消息，手动触发 open / message / close */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Array<Record<string, string>> = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

describe('FinnhubHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shares one socket between markets and routes trades by symbol', async () => {
    const sockets: FakeSocket[] = [];
    const hub = new FinnhubHub('k', (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    });
    const nvda: FeedQuote[] = [];
    const eur: FeedQuote[] = [];
    const a = new FinnhubFeed({ symbol: 'NVDA' }, hub);
    const b = new FinnhubFeed({ symbol: 'OANDA:EUR_USD' }, hub);
    await a.start((q) => nvda.push(q), () => {});
    await b.start((q) => eur.push(q), () => {});
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();
    expect(sockets[0]!.sent.map((m) => m.symbol).sort()).toEqual(['NVDA', 'OANDA:EUR_USD']);

    sockets[0]!.push({
      type: 'trade',
      data: [
        { s: 'NVDA', p: 142.1, v: 10, t: 1 },
        { s: 'OANDA:EUR_USD', p: 1.1712, v: 0, t: 2 },
        { s: 'NVDA', p: 142.15, v: 5, t: 3 },
      ],
    });
    expect(nvda).toHaveLength(1);
    expect(nvda[0]!.price.toFixed()).toBe('142.15');
    expect(nvda[0]!.volume.toFixed()).toBe('15');
    expect(eur[0]!.price.toFixed()).toBe('1.1712');

    // 一个市场停掉：只退订它，连接保留
    await a.stop();
    expect(sockets[0]!.sent.at(-1)).toEqual({ type: 'unsubscribe', symbol: 'NVDA' });
    expect(sockets[0]!.closed).toBe(false);
    // 最后一个也停掉：关闭连接且不再重连
    await b.stop();
    expect(sockets[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it('reconnects with backoff and resubscribes every symbol', async () => {
    const sockets: FakeSocket[] = [];
    const hub = new FinnhubHub('k', (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    });
    await new FinnhubFeed({ symbol: 'AMD' }, hub).start(() => {}, () => {});
    await new FinnhubFeed({ symbol: 'INTC' }, hub).start(() => {}, () => {});
    sockets[0]!.open();
    sockets[0]!.readyState = 3;
    sockets[0]!.onclose?.({}); // 服务器断开
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.sent.map((m) => m.symbol).sort()).toEqual(['AMD', 'INTC']);
  });
});

// ---------------------------------------------------------------------------
describe('YahooHub', () => {
  const spark = (rows: Array<[string, string, string]>) =>
    JSON.stringify({
      spark: { result: rows.map(([symbol, price, vol]) => ({ symbol, response: [{ meta: { regularMarketPrice: Number(price), regularMarketVolume: Number(vol), regularMarketTime: 1797871487 } }] })) },
    });

  it('fetches every subscribed symbol in one request and tracks volume deltas', async () => {
    const urls: string[] = [];
    let volume = 1000;
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      volume += 50;
      return new Response(spark([['SAN.MC', '10.43', String(volume)], ['TEF.MC', '3.604', '7']]));
    }) as unknown as typeof fetch;
    const hub = new YahooHub(fetchImpl, 60_000);
    const san: FeedQuote[] = [];
    const tef: FeedQuote[] = [];
    await new YahooFeed({ symbol: 'SAN.MC' }, hub).start((q) => san.push(q), () => {});
    await new YahooFeed({ symbol: 'TEF.MC' }, hub).start((q) => tef.push(q), () => {});
    await vi.waitFor(() => expect(tef.length).toBeGreaterThan(0));
    await hub.poll();
    // 每一轮只发一个请求，带上全部代码
    expect(urls.at(-1)).toContain('symbols=SAN.MC,TEF.MC');
    expect(tef.at(-1)!.price.toFixed()).toBe('3.604');
    expect(san.at(-1)!.volume.toFixed()).toBe('50');
    hub.remove('SAN.MC', { onQuote: () => {}, onError: () => {} });
  });

  it('backs off after failures instead of hammering the API', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return new Response('rate limited', { status: 429 });
    }) as unknown as typeof fetch;
    const hub = new YahooHub(fetchImpl, 60_000);
    const errors: unknown[] = [];
    await new YahooFeed({ symbol: 'IBE.MC' }, hub).start(() => {}, (e) => errors.push(e));
    await vi.waitFor(() => expect(errors.length).toBe(1));
    await hub.poll(); // 退避期内：不发请求
    expect(calls).toBe(1);
  });

  it('declares a longer stale threshold so one missed poll does not trigger fake prices', () => {
    expect(new YahooFeed({ symbol: 'X' }, new YahooHub(vi.fn() as unknown as typeof fetch)).staleMs).toBeGreaterThanOrEqual(60_000);
  });
});

// ---------------------------------------------------------------------------
describe('FallbackSource after a market reopens', () => {
  class SilentFeed implements LiveFeed {
    readonly key = 'silent';
    push: ((q: FeedQuote) => void) | null = null;
    async start(onQuote: (q: FeedQuote) => void) {
      this.push = onQuote;
    }
    async stop() {}
  }
  const t0 = new Date('2026-12-21T14:00:00Z').getTime();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(t0);
  });
  afterEach(() => vi.useRealTimers());

  it('gives the feed a fresh grace period instead of faking prices right at the open', async () => {
    const feed = new SilentFeed();
    const live = new LiveSource(feed, { lastPrice: D('142'), tickSize: D('0.01') }, () => {});
    const sim = (from: ReturnType<typeof D>) =>
      new ProceduralSource(
        { initialPrice: from, lastPrice: from, tickSize: D('0.01'), lotSize: D('0.01'), tickIntervalMs: 1000 },
        { drift: ZERO, volatility: D('0.3'), meanReversionSpeed: ZERO, meanReversionTarget: null, jumpIntensity: ZERO, jumpMean: ZERO, jumpStdDev: ZERO, baseVolume: ONE, volumeVolCoupling: ONE, timeScale: ONE, priceFloor: D('0.01') },
        new DecimalRng(1),
      );
    const log = { info: vi.fn(), warn: vi.fn() };
    const src = new FallbackSource(live, sim, D('0.01'), log, 'NVDA', { staleMs: 20_000 });
    await src.start();
    feed.push!({ price: D('142.5'), volume: ONE, ts: new Date() });
    src.sample(new Date(t0 + 1_000));
    expect(src.mode).toBe('live');

    // 收盘后引擎不再采样；17.5 小时后重新开盘，最后一笔成交是昨天的
    const reopen = t0 + 17.5 * 3600_000;
    vi.setSystemTime(reopen);
    src.sample(new Date(reopen));
    expect(src.mode).toBe('live'); // 开盘第一秒不会因为"隔夜没成交"就切到模拟行情
    src.sample(new Date(reopen + 10_000));
    expect(src.mode).toBe('live');
    // 开盘后真的一直没有报价，宽限期过了才降级
    src.sample(new Date(reopen + 21_000));
    expect(src.mode).toBe('fallback');
  });

  const stockSource = async (lastPrice: string) => {
    const feed = new SilentFeed();
    const live = new LiveSource(feed, { lastPrice: D(lastPrice), tickSize: D('0.01') }, () => {});
    const sim = (from: ReturnType<typeof D>) =>
      new ProceduralSource(
        { initialPrice: from, lastPrice: from, tickSize: D('0.01'), lotSize: D('0.01'), tickIntervalMs: 1000 },
        { drift: ZERO, volatility: D('0.3'), meanReversionSpeed: ZERO, meanReversionTarget: null, jumpIntensity: ZERO, jumpMean: ZERO, jumpStdDev: ZERO, baseVolume: ONE, volumeVolCoupling: ONE, timeScale: ONE, priceFloor: D('0.01') },
        new DecimalRng(1),
      );
    const src = new FallbackSource(live, sim, D('0.01'), { info: vi.fn(), warn: vi.fn() }, 'NVDA', { staleMs: 90_000, startupTimeoutMs: 20_000 });
    await src.start();
    const quote = (price: string, ts: number, reference = false) => feed.push!({ price: D(price), volume: ZERO, ts: new Date(ts), reference });
    const at = (ms: number) => {
      vi.setSystemTime(t0 + ms);
      return new Date(t0 + ms);
    };
    return { src, quote, at };
  };

  it('shows the official close while the market is closed, then opens on the newest trade', async () => {
    const { src, quote, at } = await stockSource('209.76'); // 库里留下的旧价
    expect(src.syncIdle(at(0)).toFixed()).toBe('209.76'); // 还没有报价：保持原价
    quote('141.44', t0 - 17 * 3600_000, true);
    expect(src.syncIdle(at(1_000)).toFixed()).toBe('141.44');
    expect(src.current().toFixed()).toBe('141.44');
    // 盘前成交不改变休市显示价，但开盘第一笔用它
    quote('142.10', t0 + 2_000);
    expect(src.syncIdle(at(3_000)).toFixed()).toBe('141.44');
    // 休市期间启动、很久后才开盘：开盘第一秒不会切到模拟行情
    expect(src.sample(at(3600_000))!.price.toFixed()).toBe('142.1');
    expect(src.mode).toBe('live');
  });

  it('ignores a reference quote older than the last trade and still detects a dead feed', async () => {
    const { src, quote, at } = await stockSource('140');
    quote('142', t0);
    expect(src.sample(at(1_000))!.price.toFixed()).toBe('142');
    at(60_000);
    quote('141', t0 - 5_000, true);
    expect(src.sample(at(60_000))).toBeNull(); // 60 秒没成交：仍是真实行情，且不会退回更旧的价格
    expect(src.mode).toBe('live');
    src.sample(at(91_000));
    expect(src.mode).toBe('fallback');
    // 收盘后拿真实收盘价替换模拟价
    expect(src.syncIdle(at(92_000)).toFixed()).toBe('141');
    expect(src.mode).toBe('live');
  });

  it('adds a Yahoo reference to Finnhub stocks without double counting volume', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ spark: { result: [{ symbol: 'NVDA', response: [{ meta: { regularMarketPrice: 141.44, regularMarketVolume: 9, regularMarketTime: 1797871487 } }] }] } })),
    ) as unknown as typeof fetch;
    const yahoo = new YahooHub(fetchImpl, 60_000);
    const feed = new FinnhubFeed({ symbol: 'NVDA' }, new FinnhubHub('k', (url) => new FakeSocket(url)), yahoo);
    const quotes: FeedQuote[] = [];
    await feed.start((q) => quotes.push(q), () => {});
    await vi.waitFor(() => expect(quotes).toHaveLength(1));
    expect(quotes[0]).toMatchObject({ reference: true });
    expect(quotes[0]!.price.toFixed()).toBe('141.44');
    expect(quotes[0]!.volume.isZero()).toBe(true);
    await feed.stop();
    expect(yahoo.symbols()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
const baseSpec = { initialPrice: D(42), lastPrice: D(42), tickSize: D('0.01'), lotSize: D(1), tickIntervalMs: 1000 };
const baseParams: ProceduralParams = {
  drift: ZERO,
  volatility: D(4),
  meanReversionSpeed: D(15),
  meanReversionTarget: null,
  jumpIntensity: D(700),
  jumpMean: ZERO,
  jumpStdDev: D('0.06'),
  baseVolume: D(600),
  volumeVolCoupling: D('2.5'),
  timeScale: D(60),
  priceFloor: D('0.01'),
};
const fihSeed = (seedMarkets as Array<{ code: string; engine?: { dynamics?: unknown } }>).find((m) => m.code === 'FIH')!;
const fihDynamics = dynamicsSchema.parse(fihSeed.engine!.dynamics);

describe('ProceduralSource dynamics', () => {
  it('seeded procedural markets all have a valid dynamics config', () => {
    for (const code of ['MEOW', 'FIH']) {
      const m = (seedMarkets as Array<{ code: string; engine?: { dynamics?: unknown } }>).find((x) => x.code === code)!;
      expect(parseDynamics(m.engine?.dynamics), code).not.toBeNull();
    }
    expect(parseDynamics({ regimes: [] })).toBeNull(); // 坏配置退回旧模型，而不是让市场挂掉
    expect(parseDynamics(null)).toBeNull();
  });

  it('is deterministic for a given seed', () => {
    const a = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fihDynamics }, new DecimalRng('x'));
    const b = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fihDynamics }, new DecimalRng('x'));
    let now = 0;
    for (let i = 0; i < 300; i++) {
      now += 1000;
      const qa = a.sample(new Date(now));
      const qb = b.sample(new Date(now));
      expect(qa.price.eq(qb.price)).toBe(true);
      expect(qa.volume.eq(qb.volume)).toBe(true);
      expect(a.regime()).toBe(b.regime());
    }
  });

  it('keeps the legacy model bit-for-bit when dynamics is not configured', () => {
    const legacy = new ProceduralSource(baseSpec, baseParams, new DecimalRng('y'));
    const explicitNull = new ProceduralSource(baseSpec, { ...baseParams, dynamics: null }, new DecimalRng('y'));
    for (let i = 1; i <= 100; i++) expect(legacy.sample(new Date(i * 1000)).price.eq(explicitNull.sample(new Date(i * 1000)).price)).toBe(true);
    expect(legacy.regime()).toBeNull();
  });

  it('switches between hidden regimes over time', () => {
    // 同一套市况，只把平均持续时间缩到 30 秒，让测试跑得快
    const fast = { ...fihDynamics, regimes: fihDynamics.regimes.map((r) => ({ ...r, meanDurationSec: '30' })) };
    const src = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fast }, new DecimalRng('regimes'));
    const seen = new Set<string>();
    for (let i = 1; i <= 1200; i++) {
      src.sample(new Date(i * 1000));
      seen.add(src.regime()!);
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
  });

  it('wicks are transient: they spike for at most wickMaxTicks and leave the underlying path untouched', () => {
    // 只开插针（每 tick 都插），关掉扩散与跳跃，底层价格恒定
    const wicky: DynamicsConfig = dynamicsSchema.parse({
      regimes: [{ key: 'only', weight: 1, meanDurationSec: 1000 }],
      wicksPerHour: 3600,
      wickSize: '0.05',
      wickMaxTicks: 1,
    });
    const flat = { ...baseParams, volatility: ZERO, jumpIntensity: ZERO, meanReversionSpeed: ZERO };
    const src = new ProceduralSource(baseSpec, { ...flat, dynamics: wicky }, new DecimalRng('wick'));
    let spikes = 0;
    for (let i = 1; i <= 200; i++) {
      const p = src.sample(new Date(i * 1000)).price;
      if (!p.eq(42)) spikes += 1;
      // 单 tick 插针：幅度可以很大，但不会改变底层价格（下一 tick 没插针时回到 42）
      expect(p.gt(20) && p.lt(90)).toBe(true);
    }
    expect(spikes).toBeGreaterThan(100);
    const calm = new ProceduralSource(baseSpec, { ...flat, dynamics: { ...wicky, wicksPerHour: '0' } }, new DecimalRng('wick'));
    for (let i = 1; i <= 50; i++) expect(calm.sample(new Date(i * 1000)).price.toFixed(2)).toBe('42.00');
  });

  it('stays within a sane range over an hour of wild ticks (the anchor still matters in the long run)', () => {
    const src = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fihDynamics }, new DecimalRng('range'));
    let lo = Infinity;
    let hi = 0;
    for (let i = 1; i <= 3600; i++) {
      const p = Number(src.sample(new Date(i * 1000)).price);
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
    }
    expect(lo).toBeGreaterThan(42 / 20);
    expect(hi).toBeLessThan(42 * 20);
  });

  it('the band centre drifts on its own, and a restart does not snap the price back to the anchor', () => {
    // 关掉扩散 / 跳跃 / 插针、自由区宽度 0、κ 很大：价格几乎就贴着"漂移中心"走
    const flat = { ...baseParams, volatility: ZERO, jumpIntensity: ZERO, meanReversionSpeed: D(2000) };
    const drifting = dynamicsSchema.parse({ regimes: [{ key: 'only', weight: 1, meanDurationSec: 1000 }], anchorDrift: '0.3', anchorDriftHalfLifeSec: '600' });
    const src = new ProceduralSource(baseSpec, { ...flat, dynamics: drifting }, new DecimalRng('drift'));
    let lo = Infinity;
    let hi = 0;
    for (let i = 1; i <= 1800; i++) {
      const p = Number(src.sample(new Date(i * 1000)).price);
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
    }
    expect(hi / lo).toBeGreaterThan(1.1); // 中心确实在动
    const still = new ProceduralSource(baseSpec, { ...flat, dynamics: { ...drifting, anchorDrift: '0' } }, new DecimalRng('drift'));
    for (let i = 1; i <= 50; i++) expect(still.sample(new Date(i * 1000)).price.toFixed(2)).toBe('42.00');

    // 重启时价格在锚点的 1.3 倍：漂移中心从当前价附近出发，第一 tick 不会被硬拉回 42
    const restarted = new ProceduralSource({ ...baseSpec, lastPrice: D('54.6') }, { ...flat, dynamics: drifting }, new DecimalRng('restart'));
    expect(Number(restarted.sample(new Date(1000)).price)).toBeGreaterThan(50);
  });

  it('the price path does not depend on anything outside the source (no player input)', () => {
    // 同一种子、同一时刻序列 → 同一价格；中间无论发生多少"外部调用"（读价格）都不影响
    const a = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fihDynamics }, new DecimalRng('iso'));
    const b = new ProceduralSource(baseSpec, { ...baseParams, dynamics: fihDynamics }, new DecimalRng('iso'));
    for (let i = 1; i <= 200; i++) {
      for (let k = 0; k < 5; k++) b.current();
      expect(a.sample(new Date(i * 1000)).price.eq(b.sample(new Date(i * 1000)).price)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
const dec = (v: string) => new Prisma.Decimal(v);
const order = (o: Partial<QuestOrderRow>): QuestOrderRow => ({
  userId: 'u',
  marketId: 'm',
  side: 'SELL',
  type: 'MARKET',
  source: 'USER',
  liquidity: 'TAKER',
  fillPrice: dec('100'),
  closedQuantity: dec('0'),
  openedQuantity: dec('1'),
  realizedPnl: null,
  realizedRoe: null,
  filledAt: new Date('2026-12-22T10:00:00Z'),
  position: { leverage: dec('5') },
  ...o,
});
/** 第 n 分钟的平仓成交（用来排连胜顺序） */
const closeAt = (min: number, o: Partial<QuestOrderRow>) =>
  order({ closedQuantity: dec('1'), openedQuantity: dec('0'), filledAt: new Date(Date.UTC(2026, 11, 22, 10, min)), ...o });
const position = (p: Partial<QuestPositionRow>): QuestPositionRow => ({
  userId: 'u',
  marketId: 'm',
  side: 'LONG',
  status: 'CLOSED',
  openedAt: new Date('2026-12-22T10:00:00Z'),
  closedAt: new Date('2026-12-22T10:05:00Z'),
  leverage: dec('5'),
  ...p,
});
const quest = (id: string) => XMAS_QUESTS.find((q) => q.id === id)!;

describe('quest progress', () => {
  it('has exactly one quest per market', () => {
    const markets = XMAS_QUESTS.map((q) => q.market);
    expect(new Set(markets).size).toBe(markets.length);
    expect(new Set(XMAS_QUESTS.map((q) => q.id)).size).toBe(XMAS_QUESTS.length);
  });

  it('win streak: losing closes and liquidations reset it, progress keeps the best run', () => {
    const rows = [
      closeAt(5, { realizedPnl: dec('2') }),
      closeAt(1, { realizedPnl: dec('5') }), // 顺序打乱也按成交时间算
      closeAt(10, { realizedPnl: dec('-1') }), // 亏一笔：清零
      closeAt(20, { realizedPnl: dec('3') }),
      closeAt(30, { realizedPnl: dec('3'), source: 'LIQUIDATION' }), // 被强平：清零
      closeAt(40, { realizedPnl: dec('1'), source: 'TAKE_PROFIT' }),
      closeAt(50, { realizedPnl: dec('1') }),
      order({ openedQuantity: dec('1'), filledAt: new Date(Date.UTC(2026, 11, 22, 10, 45)) }), // 开仓不影响连胜
    ];
    expect(evaluate(quest('meow-streak'), rows, [])).toMatchObject({ current: '2', done: false });
    expect(evaluate(quest('meow-streak'), [...rows, closeAt(55, { realizedPnl: dec('4') })], [])).toMatchObject({ current: '3', done: true });
    // 连胜之后再亏，已经达成的进度不会掉
    expect(evaluate(quest('meow-streak'), [...rows, closeAt(55, { realizedPnl: dec('4') }), closeAt(59, { realizedPnl: dec('-9') })], []).done).toBe(true);
  });

  it('loss quests: own close, big enough loss, leverage cap; liquidations never count', () => {
    const q = quest('fih-loss'); // 亏 ≥ 50%，杠杆 ≤ 5x
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('-0.3') })], [])).toMatchObject({ current: '0.3', done: false });
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('-0.3') }), closeAt(2, { realizedRoe: dec('-0.52') })], [])).toMatchObject({ current: '0.52', done: true });
    // 用 10x 亏 80% 不算（杠杆超过上限）
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('-0.8'), position: { leverage: dec('10') } })], []).done).toBe(false);
    // 有效杠杆的舍入误差不算超限
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('-0.6'), position: { leverage: dec('5.00000001') } })], []).done).toBe(true);
    // 被强平的不算，赚钱的平仓不算进亏损
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('-1.02'), source: 'LIQUIDATION' })], []).current).toBe('0');
    expect(evaluate(q, [closeAt(1, { realizedRoe: dec('0.9') })], []).current).toBe('0');
    // 止损单触发也是"自己平仓"
    expect(evaluate(quest('san-loss'), [closeAt(1, { realizedRoe: dec('-0.15'), source: 'STOP_LOSS' })], []).done).toBe(true);
    expect(evaluate(quest('ibe-loss'), [closeAt(1, { realizedRoe: dec('-0.2'), position: { leverage: dec('5') } })], []).done).toBe(false);
    expect(evaluate(quest('ibe-loss'), [closeAt(1, { realizedRoe: dec('-0.2'), position: { leverage: dec('4') } })], []).done).toBe(true);
  });

  it('short profit only counts profitable buy-to-close fills', () => {
    const shortWin = closeAt(1, { side: 'BUY', realizedPnl: dec('3') });
    expect(evaluate(quest('woof-short'), [closeAt(1, { side: 'SELL', realizedPnl: dec('3') }), shortWin, shortWin], []).current).toBe('2');
    expect(evaluate(quest('woof-short'), [shortWin, shortWin, shortWin], []).done).toBe(true);
  });

  it('maker quest looks at how the order filled', () => {
    const maker = order({ type: 'LIMIT', liquidity: 'MAKER' });
    expect(evaluate(quest('btc-maker'), [order({ type: 'LIMIT', liquidity: 'TAKER' }), maker, maker], []).current).toBe('2');
    expect(evaluate(quest('btc-maker'), [maker, maker, maker], []).done).toBe(true);
  });

  it('volume sums notional of non-liquidation fills', () => {
    const rows = [
      order({ fillPrice: dec('142'), openedQuantity: dec('1000') }), // 142000
      order({ fillPrice: dec('143'), closedQuantity: dec('400'), openedQuantity: dec('0') }), // 57200
      order({ fillPrice: dec('100'), closedQuantity: dec('5000'), openedQuantity: dec('0'), source: 'LIQUIDATION' }),
    ];
    const p = evaluate(quest('nvda-volume'), rows, []);
    expect(p.current).toBe('199200');
    expect(p.done).toBe(false);
    expect(evaluate(quest('nvda-volume'), [...rows, order({ fillPrice: dec('150'), openedQuantity: dec('2006') })], []).done).toBe(true);
  });

  it('roe reports the best single close', () => {
    const p = evaluate(quest('amd-roe'), [closeAt(1, { realizedRoe: dec('0.04') }), closeAt(2, { realizedRoe: dec('0.32') })], []);
    expect(p).toMatchObject({ current: '0.32', done: false });
    expect(evaluate(quest('amd-roe'), [closeAt(1, { realizedRoe: dec('0.5') })], []).done).toBe(true);
  });

  it('both sides needs a profitable close on the long side and on the short side', () => {
    const longWin = closeAt(1, { side: 'SELL', realizedPnl: dec('2') });
    const shortWin = closeAt(2, { side: 'BUY', realizedPnl: dec('2') });
    const shortLoss = closeAt(3, { side: 'BUY', realizedPnl: dec('-2') });
    expect(evaluate(quest('intc-both'), [longWin, longWin, shortLoss], []).current).toBe('1');
    expect(evaluate(quest('intc-both'), [longWin, { ...shortWin, source: 'LIQUIDATION' }], []).current).toBe('1');
    expect(evaluate(quest('intc-both'), [longWin, shortWin], []).done).toBe(true);
  });

  it('position-based quests: hold time, leverage, round trips', () => {
    const held = position({ closedAt: new Date('2026-12-22T13:00:00Z'), openedAt: new Date('2026-12-22T10:00:00Z') });
    expect(evaluate(quest('eurusd-hold'), [], [position({ closedAt: new Date('2026-12-22T12:59:00Z') })]).done).toBe(false);
    expect(evaluate(quest('eurusd-hold'), [], [held]).done).toBe(true);
    expect(evaluate(quest('eurusd-hold'), [], [{ ...held, status: 'LIQUIDATED' }]).done).toBe(false);

    const lev5 = position({ leverage: dec('4.99999999') }); // 选 5x 开的仓，舍入后略低于 5 也算
    expect(evaluate(quest('itx-leverage'), [], [position({ leverage: dec('4') }), lev5, lev5]).current).toBe('2');
    expect(evaluate(quest('itx-leverage'), [], [lev5, lev5, position({ leverage: dec('5'), status: 'LIQUIDATED' })]).done).toBe(false);
    expect(evaluate(quest('itx-leverage'), [], [lev5, lev5, lev5]).done).toBe(true);

    const trips = Array.from({ length: 7 }, () => position({}));
    expect(evaluate(quest('tef-roundtrip'), [], [...trips, position({ status: 'LIQUIDATED' })]).done).toBe(false);
    expect(evaluate(quest('tef-roundtrip'), [], [...trips, position({})]).done).toBe(true);
  });

  it('phases and gift states follow the event clock', () => {
    expect(questPhase(new Date('2026-12-20T12:00:00Z'))).toBe('upcoming');
    expect(questPhase(new Date('2026-12-21T12:00:00Z'))).toBe('active');
    expect(questPhase(new Date('2027-01-01T12:00:00Z'))).toBe('ended');
    expect(giftState(new Date('2026-12-30T12:00:00Z'), true)).toBe('locked-time');
    expect(giftState(new Date('2027-01-01T12:00:00Z'), false)).toBe('locked-tasks');
    expect(giftState(new Date('2027-01-01T12:00:00Z'), true)).toBe('preparing');
  });
});

describe('fetchYahooHistory', () => {
  it('merges bars into aligned candles, skipping empty, placeholder and unfinished ones', async () => {
    const t = Date.parse('2026-12-21T14:30:00Z') / 1000;
    const minute = {
      timestamp: [t, t + 60, t + 120, t + 180, t + 300],
      indicators: { quote: [{ open: [10.004, 11, null, 12, 13], high: [12, 15, null, 12, 13], low: [9, 10, null, 12, 13], close: [11, 14.006, null, 12, 13], volume: [5, 6, null, 0, 7] }] },
    };
    const fetchImpl = vi.fn(async (url: string) =>
      new Response(JSON.stringify({ chart: { result: url.includes('interval=1m') ? [minute] : null } })),
    ) as unknown as typeof fetch;
    // 14:35 那一分钟已收盘，但 14:35 的 M5 还没有
    const out = await fetchYahooHistory('AMD', D('0.01'), (t + 360) * 1000, fetchImpl);
    expect(out.filter((c) => c.interval === 'M1').map((c) => c.openTime / 1000 - t)).toEqual([0, 60, 300]);
    const m5 = out.filter((c) => c.interval === 'M5');
    expect(m5).toHaveLength(1);
    expect([m5[0]!.open, m5[0]!.high, m5[0]!.low, m5[0]!.close, m5[0]!.volume].map((x) => x.toFixed())).toEqual(['10', '15', '9', '14.01', '11']);
  });
});
