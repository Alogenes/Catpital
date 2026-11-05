import { D, type Decimal, ONE, ZERO, dmax, dmin, roundToStep } from '@catpital/shared';
import type { DecimalRng } from '../../lib/random.js';
import { type CompiledDynamics, type DynamicsConfig, compileDynamics } from './dynamics.js';
import type { PriceSource, Quote, SourceOverrides } from './PriceSource.js';

const MS_PER_YEAR = D('31536000000'); // 365 天
/**
 * 单个 tick 的扩散项上限（对数价格的标准差，0.04 ≈ 每秒 ±4%）。
 * 多个事件的波动放大倍数相乘后可能达到 ×100 以上，不封顶的话一秒钟能把价格从 1 甩到 1000；
 * 正常行情远低于这个值（最狂的原 FIH 参数基础约每秒 1.1%）。
 */
const MAX_TICK_SIGMA = D('0.04');
const VOLUME_NOISE_SIGMA = D('0.25');
/** 对数正态噪声均值修正 −σ²/2，使 E[exp(σZ − σ²/2)] = 1 */
const VOLUME_NOISE_DRIFT = VOLUME_NOISE_SIGMA.pow(2).div(2).neg();
const HALF = D('0.5');

export interface ProceduralParams {
  /** μ 年化漂移 */
  drift: Decimal;
  /** σ 年化波动率 */
  volatility: Decimal;
  /** κ 均值回归速度（0 = 纯 GBM） */
  meanReversionSpeed: Decimal;
  /** θ 均值回归目标价；null = 初始价 */
  meanReversionTarget: Decimal | null;
  /** λ 年化跳跃强度 */
  jumpIntensity: Decimal;
  /** 跳跃对数幅度 ~ N(jumpMean, jumpStdDev²) */
  jumpMean: Decimal;
  jumpStdDev: Decimal;
  baseVolume: Decimal;
  volumeVolCoupling: Decimal;
  /** 模拟时间 / 真实时间 */
  timeScale: Decimal;
  priceFloor: Decimal;
  /** 市况切换 / 随机波动率 / 跳跃聚集 / 插针（见 dynamics.ts）；不填 = 旧的单一随机过程 */
  dynamics?: DynamicsConfig | null;
}

export interface ProceduralSpec {
  initialPrice: Decimal;
  lastPrice: Decimal;
  tickSize: Decimal;
  lotSize: Decimal;
  tickIntervalMs: number;
}

/**
 * 带均值回归与跳跃扩散的对数价格过程（Merton jump-diffusion + OU 均值回归）：
 *
 *   x = ln S
 *   dx = [ μ' + κ(ln θ − x) ] dt + min(σ' √dt, 4%) · Z + J · 1{U < λ dt}
 *   μ' = μ + driftOverride，σ' = σ · volMultiplier，J ~ N(jumpMean, jumpStdDev²)
 *
 *   μ 是对数价格（中位数）的漂移：μ = 0 表示没有趋势。故意不带 GBM 的 −σ²/2 项——
 *   否则波动越大价格越会系统性下滑（波动 ×100 的事件能把价格一路吸到地板价），
 *   而游戏里"波动大"应该只意味着涨跌更猛。有均值回归时价格围绕 θ 波动。
 *   成交量 = baseVolume · (1 + coupling·|Z|) · LogNormal(均值 1)，与价格波动正相关。
 *
 * 配置了 dynamics 时再叠加隐藏的市况 / 随机波动率 / 自激跳跃 / 插针（见 dynamics.ts）：
 *   σ' 再乘 市况波动倍数 × exp(v − ξ²/2)，漂移再加 市况趋势，λ 再乘 市况跳跃倍数 × (1 + 自激强度)；
 *   均值回归只作用于超出锚点自由区（±anchorBand）的部分，自由区中心随隐藏的 AR(1) 缓慢漂移（anchorDrift）。
 *   这些状态只由本市场自己的随机数推进，与任何玩家的持仓、订单无关。
 *
 * 内部保留连续的 x（不受 tickSize 舍入影响），对外输出按 tickSize 取整的价格。
 */
export class ProceduralSource implements PriceSource {
  readonly kind = 'PROCEDURAL' as const;
  private x: Decimal;
  private price: Decimal;
  private overrides: SourceOverrides = { driftOverride: ZERO, volMultiplier: ONE };
  private boost = { multiplier: ONE, startMs: 0, durationMs: 0 };
  /** 大单冲击 / 插针叠加层：输出价 = exp(x) × Π(1 + p_i × 剩余比例_i)，随时间线性回落到 0 */
  private impacts: Array<{ pct: Decimal; startMs: number; durationMs: number }> = [];

  // ---- 由参数推导、每 tick 复用的常数 ----
  private dt!: Decimal;
  private sqrtDt!: Decimal;
  private thetaLn!: Decimal;
  private floorLn!: Decimal;

  // ---- dynamics 的隐藏状态 ----
  private dyn: CompiledDynamics | null = null;
  private regimeIdx = 0;
  /** 对数波动因子（AR(1)，均值 0） */
  private logVol = ZERO;
  /** 跳跃自激强度（每次跳跃 +α，按半衰期衰减） */
  private excite = ZERO;
  /** 锚点漂移：自由区中心相对配置锚点的对数偏移（AR(1)，均值 0） */
  private anchorOffset = ZERO;

  constructor(
    private readonly spec: ProceduralSpec,
    private params: ProceduralParams,
    private readonly rng: DecimalRng,
  ) {
    this.price = spec.lastPrice;
    this.x = spec.lastPrice.ln();
    this.recompute();
    if (this.dyn) {
      this.regimeIdx = this.pickRegime(-1);
      // 重启时让漂移中心从当前价格附近出发（截断在 ±2 个标准差内），避免重启后出现一段可预测的"回锚"行情
      const lim = this.dyn.anchorDrift.mul(2);
      const dev = this.x.minus(this.thetaLn);
      this.anchorOffset = dev.gt(lim) ? lim : dev.lt(lim.neg()) ? lim.neg() : dev;
    }
  }

  async start() {}
  async stop() {}

  current() {
    return this.price;
  }

  /** 当前市况（调试 / 管理面板用）；旧模型返回 null */
  regime(): string | null {
    return this.dyn ? this.dyn.regimes[this.regimeIdx]!.key : null;
  }

  setParams(params: Partial<ProceduralParams>) {
    const hadDynamics = this.dyn !== null;
    this.params = { ...this.params, ...params };
    this.recompute();
    if (this.dyn && (!hadDynamics || this.regimeIdx >= this.dyn.regimes.length)) this.regimeIdx = this.pickRegime(-1);
  }

  private recompute() {
    const p = this.params;
    this.dt = D(this.spec.tickIntervalMs).mul(p.timeScale).div(MS_PER_YEAR);
    this.sqrtDt = this.dt.sqrt();
    this.thetaLn = (p.meanReversionTarget ?? this.spec.initialPrice).ln();
    this.floorLn = this.floor().ln();
    this.dyn = p.dynamics ? compileDynamics(p.dynamics, this.spec.tickIntervalMs) : null;
  }

  setOverrides(overrides: SourceOverrides) {
    this.overrides = overrides;
  }

  private floor() {
    return dmax(this.params.priceFloor, this.spec.tickSize);
  }

  private quantize(rawPrice: Decimal) {
    return dmax(this.floor(), roundToStep(rawPrice, this.spec.tickSize, 'nearest'));
  }

  boostVolatility(multiplier: Decimal, durationMs: number, now: Date) {
    // 叠加取较大者：连续大单不会无限叠加
    const cur = this.boostFactor(now.getTime());
    this.boost = { multiplier: multiplier.gt(cur) ? multiplier : cur, startMs: now.getTime(), durationMs };
  }

  private boostFactor(nowMs: number): Decimal {
    const { multiplier, startMs, durationMs } = this.boost;
    if (durationMs <= 0 || nowMs >= startMs + durationMs) return ONE;
    const remaining = D(startMs + durationMs - nowMs).div(D(durationMs));
    return ONE.plus(multiplier.minus(ONE).mul(remaining));
  }

  /** 按权重随机挑一个市况（exclude = 当前市况，切换时不会"切回自己"） */
  private pickRegime(exclude: number): number {
    const regimes = this.dyn!.regimes;
    const total = regimes.reduce((acc, r, i) => (i === exclude ? acc : acc.plus(r.weight)), ZERO);
    let u = this.rng.uniform().mul(total);
    for (let i = 0; i < regimes.length; i++) {
      if (i === exclude) continue;
      u = u.minus(regimes[i]!.weight);
      if (u.lte(0)) return i;
    }
    // 舍入兜底：返回最后一个可选项
    for (let i = regimes.length - 1; i >= 0; i--) if (i !== exclude) return i;
    return 0;
  }

  sample(now: Date = new Date()): Quote {
    return this.dyn ? this.sampleDynamic(now, this.dyn) : this.sampleClassic(now);
  }

  /** 旧模型：单一 jump-diffusion + 均值回归（随机数消耗顺序保持不变，固定种子的结果与以前一致） */
  private sampleClassic(now: Date): Quote {
    const p = this.params;
    const sigma = p.volatility.mul(this.overrides.volMultiplier).mul(this.boostFactor(now.getTime()));
    const mu = p.drift.plus(this.overrides.driftOverride);
    const tickSigma = dmin(sigma.mul(this.sqrtDt), MAX_TICK_SIGMA);

    const z = this.rng.normal();
    let dx = mu
      .plus(p.meanReversionSpeed.mul(this.thetaLn.minus(this.x)))
      .mul(this.dt)
      .plus(tickSigma.mul(z));

    if (p.jumpIntensity.gt(0) && this.rng.uniform().lt(p.jumpIntensity.mul(this.dt))) {
      dx = dx.plus(p.jumpMean.plus(p.jumpStdDev.mul(this.rng.normal())));
    }

    this.advance(dx);
    this.price = this.quantize(this.x.exp().mul(this.impactFactor(now.getTime())));
    return { price: this.price, volume: this.volume(z, ONE) };
  }

  /** 新模型：在旧模型上叠加隐藏市况、随机波动率、自激跳跃和插针 */
  private sampleDynamic(now: Date, d: CompiledDynamics): Quote {
    const p = this.params;
    const nowMs = now.getTime();

    // 1. 市况切换（马尔可夫链，持续时间服从指数分布）
    if (d.regimes.length > 1 && this.rng.uniform().lt(d.regimes[this.regimeIdx]!.leaveProb)) {
      this.regimeIdx = this.pickRegime(this.regimeIdx);
    }
    const reg = d.regimes[this.regimeIdx]!;

    // 2. 随机波动率：v ← ρv + ξ√(1−ρ²)·Z，波动因子 exp(v − ξ²/2) 的均值为 1
    let volFactor = ONE;
    if (d.volInnov.gt(0)) {
      this.logVol = this.logVol.mul(d.volRho).plus(d.volInnov.mul(this.rng.normal()));
      volFactor = this.logVol.plus(d.volBias).exp();
    }

    const sigma = p.volatility.mul(this.overrides.volMultiplier).mul(this.boostFactor(nowMs)).mul(reg.volMult).mul(volFactor);
    const mu = p.drift.plus(this.overrides.driftOverride);
    const tickSigma = dmin(sigma.mul(this.sqrtDt), MAX_TICK_SIGMA);

    // 锚点漂移：自由区中心缓慢随机游走（围绕配置的锚点）
    if (d.anchorInnov.gt(0)) this.anchorOffset = this.anchorOffset.mul(d.anchorRho).plus(d.anchorInnov.mul(this.rng.normal()));

    // 锚点自由区：区内不回归，越界部分按 κ 拉回区边（anchorBand = 0 时就是旧的线性回归）
    const dev = this.x.minus(this.thetaLn).minus(this.anchorOffset);
    const excess = dev.abs().lte(d.anchorBand) ? ZERO : dev.gt(0) ? dev.minus(d.anchorBand) : dev.plus(d.anchorBand);

    const z = this.rng.normal();
    let dx = mu
      .minus(p.meanReversionSpeed.mul(excess))
      .mul(this.dt)
      .plus(reg.trendPerTick)
      .plus(tickSigma.mul(z));

    // 3. 自激跳跃：λ' = λ · 市况倍数 · (1 + 自激强度)，自激强度有上限
    this.excite = this.excite.mul(d.exciteDecay);
    if (p.jumpIntensity.gt(0) && reg.jumpMult.gt(0)) {
      const lambda = p.jumpIntensity.mul(reg.jumpMult).mul(ONE.plus(this.excite));
      if (this.rng.uniform().lt(lambda.mul(this.dt))) {
        dx = dx.plus(p.jumpMean.plus(p.jumpStdDev.mul(this.rng.normal())));
        this.excite = dmin(d.maxExcite, this.excite.plus(d.jumpExcite));
      }
    }

    this.advance(dx);

    // 4. 插针：叠加一个 1–N 个 tick 内回落的尖刺（不改变底层 x）
    if (reg.wickProb.gt(0) && d.wickSize.gt(0) && this.rng.uniform().lt(reg.wickProb)) {
      const size = d.wickSize.mul(this.rng.normal().abs());
      const signed = this.rng.uniform().lt(HALF) ? size.neg() : size;
      const ticks = 1 + Math.min(d.wickMaxTicks - 1, Math.floor(this.rng.uniform().mul(d.wickMaxTicks).toNumber()));
      this.impacts.push({ pct: signed.exp().minus(ONE), startMs: nowMs, durationMs: ticks * this.spec.tickIntervalMs });
    }

    this.price = this.quantize(this.x.exp().mul(this.impactFactor(nowMs)));
    return { price: this.price, volume: this.volume(z, reg.volMult) };
  }

  private advance(dx: Decimal) {
    this.x = this.x.plus(dx);
    if (this.x.lt(this.floorLn)) this.x = this.floorLn;
  }

  private volume(z: Decimal, mult: Decimal) {
    const p = this.params;
    const noise = VOLUME_NOISE_SIGMA.mul(this.rng.normal()).plus(VOLUME_NOISE_DRIFT).exp();
    const rawVolume = p.baseVolume.mul(ONE.plus(p.volumeVolCoupling.mul(z.abs()))).mul(noise).mul(mult);
    return dmax(this.spec.lotSize, roundToStep(rawVolume, this.spec.lotSize, 'down'));
  }

  /**
   * 定时事件跳空：永久平移底层随机过程（x += ln(1 + gap)），冲击叠加层保持不变。
   */
  applyGap(gapPercent: Decimal, now: Date = new Date()): Decimal {
    this.advance(ONE.plus(gapPercent).ln());
    this.price = this.quantize(this.x.exp().mul(this.impactFactor(now.getTime())));
    return this.price;
  }

  /**
   * 大单冲击：瞬间推动输出价，但不改变底层趋势；冲击在 durationMs 内线性衰减为 0，
   * 价格随之"消化"回趋势线（期间配合 boostVolatility 放大波动）。
   */
  applyImpact(pct: Decimal, durationMs: number, now: Date): Decimal {
    const nowMs = now.getTime();
    this.impacts.push({ pct, startMs: nowMs, durationMs: Math.max(1, durationMs) });
    this.price = this.quantize(this.x.exp().mul(this.impactFactor(nowMs)));
    return this.price;
  }

  private impactFactor(nowMs: number): Decimal {
    this.impacts = this.impacts.filter((i) => nowMs < i.startMs + i.durationMs);
    return this.impacts.reduce((acc, i) => {
      const remaining = D(i.startMs + i.durationMs - nowMs).div(D(i.durationMs));
      return acc.mul(ONE.plus(i.pct.mul(remaining)));
    }, ONE);
  }
}
