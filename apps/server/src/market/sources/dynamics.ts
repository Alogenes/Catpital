import { D, type Decimal, ONE, dmin } from '@catpital/shared';
import { z } from 'zod';

/**
 * 程序随机市场的"性格"配置（MarketEngineConfig.dynamics）。
 *
 * 在原有对数价格过程（漂移 + 均值回归 + 扩散 + 跳跃）之上叠加隐藏状态，让行情更难预测：
 *   0. 锚点自由区：锚点附近一段区间内没有均值回归，只有越界才被拉回（见 anchorBand）；
 *      自由区的中心本身还会缓慢、随机地漂移（见 anchorDrift），所以"锚点设在哪"并不能告诉你价格会回到哪。
 *   1. 市况（regime）：平静 / 慢牛 / 阴跌 / 震荡 / 风暴 等，按马尔可夫链随机切换，
 *      每种市况有自己的波动倍数、趋势、跳跃频率和插针频率；玩家看不到当前是哪一种，只能从走势里猜。
 *   2. 随机波动率：波动倍数本身是一个对数 AR(1) 过程（均值为 1），平静和剧烈会成片出现。
 *   3. 跳跃聚集（Hawkes 自激）：每次跳跃后短时间内再跳的概率升高，随后指数衰减；跳跃方向仍然随机。
 *   4. 插针：只持续 1–2 个 tick 的尖刺，随后立刻回到原价。会扫掉贴得太近的止损和高杠杆仓位（多空都会），
 *      但人手来不及在针尖上成交。
 *
 * 所有随机性只来自行情自己的随机数发生器（DecimalRng），不读取、也拿不到任何玩家的持仓、订单或盈亏。
 * 时长、频率一律按"真实时间"配置（不受 timeScale 影响），方便直观调手感。
 */
/** 小数一律用字符串（与其它行情参数一致，不经过二进制浮点）；为了手写方便也接受 JSON 数字 */
const DEC = /^-?\d+(\.\d+)?$/;
const dec = (check: (n: number) => boolean = () => true, msg = 'out of range') =>
  z
    .union([z.number(), z.string().regex(DEC)])
    .transform((v) => String(v))
    .refine((v) => DEC.test(v) && check(Number(v)), msg);
const positive = () => dec((n) => n > 0, 'must be > 0');
const nonNegative = () => dec((n) => n >= 0, 'must be >= 0');

export const regimeSchema = z.object({
  key: z.string().min(1),
  /** 切换时选中该市况的相对权重 */
  weight: positive(),
  /** 平均持续时间（真实秒，指数分布） */
  meanDurationSec: positive(),
  /** 波动率倍数 */
  volMult: positive().default('1'),
  /** 趋势：每真实小时的对数涨跌（0.05 ≈ 每小时 +5%），负数为下跌 */
  trendPerHour: dec().default('0'),
  /** 跳跃频率倍数 */
  jumpMult: nonNegative().default('1'),
  /** 插针频率倍数 */
  wickMult: nonNegative().default('1'),
});

export const dynamicsSchema = z.object({
  regimes: z.array(regimeSchema).min(1),
  /**
   * 锚点"自由区"半宽（对数，0.4 ≈ 锚点的 0.67–1.49 倍）：价格在区内不受均值回归影响（纯随机游走 + 市况趋势），
   * 越界部分才按 κ（meanReversionSpeed）拉回区边。0 = 旧的线性回归（一直被拉向锚点）。
   * 这样"离锚点越远越该反着做"的套路在区内完全失效，锚点只负责防止价格长期跑飞。
   */
  anchorBand: nonNegative().default('0'),
  /**
   * 锚点漂移：自由区中心 = 锚点 × exp(a)，a 是均值为 0 的隐藏 AR(1) 过程，这里是 a 的稳态标准差（对数，0 = 不漂移）。
   * 没有漂移时，自由区边界是固定的"墙"，贴着墙反着做几乎稳赚；有了漂移，墙的位置每隔几小时就悄悄变一次。
   */
  anchorDrift: nonNegative().default('0'),
  /** 锚点漂移的半衰期（真实秒）：越长，中心偏离后越久才回到配置的锚点 */
  anchorDriftHalfLifeSec: positive().default('14400'),
  /** 随机波动率：对数波动因子的稳态标准差（0 = 关闭） */
  volOfVol: nonNegative().default('0'),
  /** 随机波动率的记忆长度（真实秒） */
  volMemorySec: positive().default('600'),
  /** 跳跃自激：每次跳跃后跳跃强度倍数 +α（0 = 关闭） */
  jumpExcite: nonNegative().default('0'),
  /** 自激部分的半衰期（真实秒） */
  jumpExciteHalfLifeSec: positive().default('120'),
  /** 自激强度上限：跳跃强度最多放大到 (1 + maxExcite) 倍，防止风暴市况里跳跃无限连锁 */
  maxExcite: nonNegative().default('3'),
  /** 插针：每真实小时的平均次数（再乘市况的 wickMult） */
  wicksPerHour: nonNegative().default('0'),
  /** 插针幅度（对数）的标准差，方向随机 */
  wickSize: nonNegative().default('0'),
  /** 插针最多持续几个 tick（1 = 只出现在一个 tick 上） */
  wickMaxTicks: z.number().int().min(1).max(5).default(2),
});
export type DynamicsConfig = z.infer<typeof dynamicsSchema>;
export type RegimeConfig = z.infer<typeof regimeSchema>;

/** 数据库里存的 JSON → 配置；null / 解析失败返回 null（退回旧模型，不让一条坏配置把市场整个停掉） */
export function parseDynamics(raw: unknown): DynamicsConfig | null {
  if (raw === null || raw === undefined) return null;
  const r = dynamicsSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export interface CompiledRegime {
  key: string;
  /** 本 tick 离开该市况的概率 */
  leaveProb: Decimal;
  volMult: Decimal;
  /** 每 tick 的对数趋势 */
  trendPerTick: Decimal;
  jumpMult: Decimal;
  /** 本 tick 出现插针的概率 */
  wickProb: Decimal;
  weight: Decimal;
}

/** 预先按 tick 间隔换算成每 tick 的 Decimal 常数，采样时不再做 exp / ln */
export interface CompiledDynamics {
  regimes: CompiledRegime[];
  /** AR(1) 系数 ρ = exp(−Δ / memory) */
  volRho: Decimal;
  /** 新息系数 ξ·√(1 − ρ²) */
  volInnov: Decimal;
  /** −ξ²/2：使 E[exp(v − ξ²/2)] = 1 */
  volBias: Decimal;
  /** 自激部分每 tick 的衰减倍数 */
  exciteDecay: Decimal;
  jumpExcite: Decimal;
  maxExcite: Decimal;
  /** 锚点自由区半宽（对数） */
  anchorBand: Decimal;
  /** 锚点漂移 AR(1)：a ← ρ·a + 新息系数·Z */
  anchorRho: Decimal;
  anchorInnov: Decimal;
  /** 稳态标准差（初始化时用来截断） */
  anchorDrift: Decimal;
  wickSize: Decimal;
  wickMaxTicks: number;
}

const SEC_PER_HOUR = D(3600);
const LN2 = D(2).ln();

export function compileDynamics(cfg: DynamicsConfig, tickIntervalMs: number): CompiledDynamics {
  const dt = D(tickIntervalMs).div(1000); // 真实秒
  const perHour = dt.div(SEC_PER_HOUR);
  const xi = D(cfg.volOfVol);
  const rho = dt.div(D(cfg.volMemorySec)).neg().exp();
  const anchorRho = LN2.mul(dt).div(D(cfg.anchorDriftHalfLifeSec)).neg().exp();
  return {
    regimes: cfg.regimes.map((r) => ({
      key: r.key,
      leaveProb: cfg.regimes.length > 1 ? dmin(ONE, dt.div(D(r.meanDurationSec))) : D(0),
      volMult: D(r.volMult),
      trendPerTick: D(r.trendPerHour).mul(perHour),
      jumpMult: D(r.jumpMult),
      wickProb: dmin(ONE, D(cfg.wicksPerHour).mul(D(r.wickMult)).mul(perHour)),
      weight: D(r.weight),
    })),
    volRho: rho,
    volInnov: xi.mul(ONE.minus(rho.mul(rho)).sqrt()),
    volBias: xi.mul(xi).div(2).neg(),
    exciteDecay: LN2.mul(dt).div(D(cfg.jumpExciteHalfLifeSec)).neg().exp(),
    jumpExcite: D(cfg.jumpExcite),
    maxExcite: D(cfg.maxExcite),
    anchorBand: D(cfg.anchorBand),
    anchorRho,
    anchorInnov: D(cfg.anchorDrift).mul(ONE.minus(anchorRho.mul(anchorRho)).sqrt()),
    anchorDrift: D(cfg.anchorDrift),
    wickSize: D(cfg.wickSize),
    wickMaxTicks: cfg.wickMaxTicks,
  };
}
