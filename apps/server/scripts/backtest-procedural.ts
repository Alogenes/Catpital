/**
 * 程序随机市场回测：用真正的 ProceduralSource 生成行情，再拿几种"常见玩法"去跑，看能不能稳定赚钱。
 *
 *   pnpm --filter @catpital/server exec tsx scripts/backtest-procedural.ts --market FIH --hours 24 [--seed prisma/seed/markets.json] [--rng 1] [--legacy]
 *
 *   --seed    市场种子文件（可以指向旧版本的 markets.json 做新旧对比）
 *   --legacy  忽略种子里的 dynamics，强制用旧的单一随机过程
 *   --json    只输出一行 JSON（方便批量汇总）
 *
 * 策略都按该市场的 taker 手续费、维持保证金率计算强平；行情只由随机数决定，策略不会反过来影响价格。
 */
import { readFileSync } from 'node:fs';
import { D } from '@catpital/shared';
import { DecimalRng } from '../src/lib/random.js';
import { ProceduralSource } from '../src/market/sources/ProceduralSource.js';
import { parseDynamics } from '../src/market/sources/dynamics.js';
import { marketSeedSchema } from '../src/seed/seedMarkets.js';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) args.set(a.slice(2), 'true');
  else args.set(a.slice(2), next), i++;
}
const code = (args.get('market') ?? 'FIH').toUpperCase();
const hours = Number(args.get('hours') ?? 6);
const seedFile = args.get('seed') ?? new URL('../prisma/seed/markets.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const legacy = args.get('legacy') === 'true';
const rngSeed = args.get('rng') ?? '1';
const asJson = args.get('json') === 'true';

const seeds = (JSON.parse(readFileSync(seedFile, 'utf8')) as unknown[]).map((m) => marketSeedSchema.parse(m));
const m = seeds.find((s) => s.code === code);
if (!m?.engine) throw new Error(`no procedural market ${code} in ${seedFile}`);
const e = m.engine;
const initial = D(m.initialPrice);
const anchor = e.meanReversionTarget ? Number(e.meanReversionTarget) : Number(m.initialPrice);
const src = new ProceduralSource(
  { initialPrice: initial, lastPrice: initial, tickSize: D(m.tickSize), lotSize: D(m.lotSize), tickIntervalMs: m.tickIntervalMs },
  {
    drift: D(e.drift),
    volatility: D(e.volatility),
    meanReversionSpeed: D(e.meanReversionSpeed),
    meanReversionTarget: e.meanReversionTarget ? D(e.meanReversionTarget) : null,
    jumpIntensity: D(e.jumpIntensity),
    jumpMean: D(e.jumpMean),
    jumpStdDev: D(e.jumpStdDev),
    baseVolume: D(e.baseVolume),
    volumeVolCoupling: D(e.volumeVolCoupling),
    timeScale: D(e.timeScale),
    priceFloor: D(e.priceFloor),
    dynamics: legacy ? null : parseDynamics(e.dynamics ?? null),
  },
  new DecimalRng(`${code}:backtest:${rngSeed}`),
);

// ---------------- 生成行情 ----------------
const N = Math.round(hours * 3600 * (1000 / m.tickIntervalMs));
const px = new Float64Array(N);
const regimeTime = new Map<string, number>();
let now = Date.UTC(2026, 11, 21);
const t0 = performance.now();
for (let i = 0; i < N; i++) {
  now += m.tickIntervalMs;
  px[i] = Number(src.sample(new Date(now)).price);
  const r = src.regime();
  if (r) regimeTime.set(r, (regimeTime.get(r) ?? 0) + 1);
}
const simMs = performance.now() - t0;

// ---------------- 统计 ----------------
const ln = Math.log;
const std = (a: number[]) => {
  const mu = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - mu) ** 2, 0) / Math.max(1, a.length - 1));
};
const quantile = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]!;
};
const returns = (step: number) => {
  const out: number[] = [];
  for (let i = step; i < N; i += step) out.push(ln(px[i]! / px[i - step]!));
  return out;
};
const autocorr = (r: number[]) => {
  const mu = r.reduce((s, v) => s + v, 0) / r.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < r.length; i++) {
    den += (r[i]! - mu) ** 2;
    if (i > 0) num += (r[i]! - mu) * (r[i - 1]! - mu);
  }
  return den === 0 ? 0 : num / den;
};
const tick = returns(1);
const r1m = returns(60);
const r5m = returns(300);
const r15m = returns(900);
const r1h = returns(3600);
const dev: number[] = [];
for (let i = 0; i < N; i += 60) dev.push(ln(px[i]! / anchor));

// ---------------- 策略 ----------------
const taker = Number(m.takerFeeRate);
const mmr = Number(m.maintenanceMarginRate);
const liqFee = Number(m.liquidationFeeRate);
const maxLev = Number(m.maxLeverage);

interface Trade {
  roe: number;
  liquidated: boolean;
}
type Signal = (i: number) => 1 | -1 | 0;
type Exit = (i: number, side: 1 | -1, entryIdx: number) => boolean;

/** 逐 tick 推进：分钟边界上看信号开仓 / 平仓，每个 tick 检查强平（插针也算） */
function run(lev: number, signal: Signal, exit: Exit, tp?: number): Trade[] {
  const trades: Trade[] = [];
  let side: 1 | -1 | 0 = 0;
  let entry = 0;
  let entryIdx = 0;
  const liqMove = 1 / lev - mmr;
  for (let i = 3600; i < N; i++) {
    const p = px[i]!;
    if (side !== 0) {
      const move = side * (p / entry - 1);
      if (move <= -liqMove) {
        // 与引擎一致：按触发时的市价强平，跳空穿仓的部分照样亏（没有负余额保护），另收强平罚金
        trades.push({ roe: lev * move - (taker + liqFee) * lev * (1 + p / entry), liquidated: true });
        side = 0;
        continue;
      }
      const roeNow = lev * move;
      if ((tp !== undefined && roeNow >= tp) || (i % 60 === 0 && exit(i, side, entryIdx))) {
        trades.push({ roe: roeNow - taker * lev * (1 + p / entry), liquidated: false });
        side = 0;
      }
      continue;
    }
    if (i % 60 !== 0) continue;
    const s = signal(i);
    if (s !== 0) {
      side = s;
      entry = p;
      entryIdx = i;
    }
  }
  return trades;
}

const summary = (t: Trade[]) => {
  const roes = t.map((x) => x.roe);
  return {
    trades: t.length,
    winRate: t.length ? +(t.filter((x) => x.roe > 0).length / t.length).toFixed(3) : null,
    meanRoe: t.length ? +(roes.reduce((s, v) => s + v, 0) / t.length).toFixed(4) : null,
    medianRoe: t.length ? +quantile(roes, 0.5).toFixed(4) : null,
    liquidated: t.filter((x) => x.liquidated).length,
  };
};

const lev = Math.min(10, maxLev);
const devAbs = dev.map(Math.abs);
const k = quantile(devAbs, 0.7);
// 1) 锚点回归：离锚点足够远就押它回来；回到锚点或 60 分钟后离场
const anchorRev = run(
  lev,
  (i) => {
    const d = ln(px[i]! / anchor);
    return d < -k ? 1 : d > k ? -1 : 0;
  },
  (i, side, at) => side * ln(px[i]! / anchor) >= 0 || i - at >= 3600,
);
// 1b) 耐心版锚点回归：2 倍杠杆，只在离锚点很远（|偏离| 90 分位）时进场，回到锚点或 12 小时后离场。
//     有界的随机市场都会有这种"极端偏离迟早回来"的长周期优势，只能削弱、不能消除，这里用来量化它
const k90 = quantile(devAbs, 0.9);
const patient = run(
  2,
  (i) => {
    const d = ln(px[i]! / anchor);
    return d < -k90 ? 1 : d > k90 ? -1 : 0;
  },
  (i, side, at) => side * ln(px[i]! / anchor) >= 0 || i - at >= 12 * 3600,
);
// 2) 布林带反转：1 分钟收盘价偏离 30 分钟均线 2 个标准差就反着做，回到均线或 30 分钟后离场
const closes = (i: number, n: number) => {
  const out: number[] = [];
  for (let j = i - (n - 1) * 60; j <= i; j += 60) out.push(px[j]!);
  return out;
};
const zscore = (i: number) => {
  const c = closes(i, 30);
  const mu = c.reduce((s, v) => s + v, 0) / c.length;
  const sd = std(c);
  return sd === 0 ? 0 : (px[i]! - mu) / sd;
};
const bollinger = run(
  lev,
  (i) => {
    const z = zscore(i);
    return z < -2 ? 1 : z > 2 ? -1 : 0;
  },
  (i, side, at) => side * zscore(i) >= -0.2 || i - at >= 1800,
);
// 3) 追涨杀跌：5 分钟涨跌超过 1.5 个标准差就跟，拿 5 分钟
const sd5 = std(r5m);
const momentum = run(
  lev,
  (i) => {
    const r = ln(px[i]! / px[i - 300]!);
    return r > 1.5 * sd5 ? 1 : r < -1.5 * sd5 ? -1 : 0;
  },
  (i, _s, at) => i - at >= 300,
);
// 4) 抄底 / 摸顶：1 分钟急涨急跌超过 3 个标准差就反着做，拿 10 分钟
const sd1 = std(r1m);
const fade = run(
  lev,
  (i) => {
    const r = ln(px[i]! / px[i - 60]!);
    return r < -3 * sd1 ? 1 : r > 3 * sd1 ? -1 : 0;
  },
  (i, _s, at) => i - at >= 600,
);
// 5) 抛硬币：每 10 分钟随机一个方向，拿 10 分钟（基准线）
let lcg = 12345;
const coin = () => ((lcg = (lcg * 1103515245 + 12345) % 2147483648) < 1073741824 ? 1 : -1) as 1 | -1;
const coinFlip = run(lev, () => coin(), (i, _s, at) => i - at >= 600);
// 6) 典型赌徒：满杠杆、随机方向，赚 20% 就跑，否则拿 30 分钟或爆仓
const degen = run(maxLev, () => coin(), (i, _s, at) => i - at >= 1800, 0.2);

const result = {
  market: code,
  model: legacy || !e.dynamics ? 'legacy' : 'dynamics',
  seedFile: seedFile.split(/[\\/]/).pop(),
  rng: rngSeed,
  hours,
  msPerTick: +(simMs / N).toFixed(3),
  price: { start: Number(m.initialPrice), end: px[N - 1], min: Math.min(...px), max: Math.max(...px) },
  vol: {
    perTick: +std(tick).toFixed(5),
    per1m: +std(r1m).toFixed(4),
    per1h: +std(r1h).toFixed(4),
  },
  autocorr: { '1m': +autocorr(r1m).toFixed(3), '5m': +autocorr(r5m).toFixed(3), '15m': +autocorr(r15m).toFixed(3) },
  anchorDev: { p10: +quantile(dev, 0.1).toFixed(3), p50: +quantile(dev, 0.5).toFixed(3), p90: +quantile(dev, 0.9).toFixed(3) },
  regimeShare: Object.fromEntries([...regimeTime].map(([k2, v]) => [k2, +(v / N).toFixed(3)])),
  leverage: lev,
  strategies: {
    anchorReversion: summary(anchorRev),
    patientAnchor2x: summary(patient),
    bollingerFade: summary(bollinger),
    momentum: summary(momentum),
    fadeSpikes: summary(fade),
    coinFlip: summary(coinFlip),
    degenMaxLev: summary(degen),
  },
};
console.log(asJson ? JSON.stringify(result) : JSON.stringify(result, null, 2));
