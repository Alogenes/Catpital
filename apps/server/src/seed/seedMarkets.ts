import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { tradingHoursSchema } from '../lib/tradingHours.js';
import { dynamicsSchema } from '../market/sources/dynamics.js';

const dec = z.string().regex(/^-?\d+(\.\d+)?$/);

export const marketSeedSchema = z.object({
  code: z.string().regex(/^[A-Z0-9_-]{1,32}$/),
  name: z.string(),
  nameI18n: z.record(z.string()).default({}),
  kind: z.enum(['STOCK', 'CRYPTO', 'FOREX']),
  dataSource: z.enum(['PROCEDURAL', 'LIVE_API']).default('PROCEDURAL'),
  status: z.enum(['ACTIVE', 'HALTED', 'DELISTED']).default('ACTIVE'),
  adapterKey: z.string().optional(),
  adapterSymbol: z.string().optional(),
  feedDelaySec: z.number().int().min(0).default(0),
  tradingHours: tradingHoursSchema,
  tickIntervalMs: z.number().int().min(100).default(1000),
  tickSize: dec,
  lotSize: dec,
  minNotional: dec,
  maxLeverage: dec,
  maintenanceMarginRate: dec,
  makerFeeRate: dec,
  takerFeeRate: dec,
  liquidationFeeRate: dec.default('0'),
  initialPrice: dec,
  sortOrder: z.number().int().default(0),
  engine: z
    .object({
      drift: dec.default('0'),
      volatility: dec,
      meanReversionSpeed: dec.default('0'),
      meanReversionTarget: dec.optional(),
      jumpIntensity: dec.default('0'),
      jumpMean: dec.default('0'),
      jumpStdDev: dec.default('0'),
      baseVolume: dec,
      volumeVolCoupling: dec.default('1'),
      timeScale: dec.default('1'),
      priceFloor: dec,
      impactLiquidity: dec.optional(),
      impactCap: dec.optional(),
      impactExponent: dec.optional(),
      impactVolBoost: dec.optional(),
      impactDecaySec: z.number().int().min(0).optional(),
      dynamics: dynamicsSchema.optional(),
    })
    .optional(),
});
export type MarketSeed = z.infer<typeof marketSeedSchema>;

/** 幂等导入市场：已存在的市场只更新规格，不覆盖 lastPrice（避免重置行情） */
export async function seedMarkets(db: PrismaClient, raw: unknown) {
  const items = z.array(marketSeedSchema).parse(raw);
  for (const { engine, ...m } of items) {
    const spec = { ...m, adapterKey: m.adapterKey ?? null, adapterSymbol: m.adapterSymbol ?? null };
    const market = await db.market.upsert({
      where: { code: m.code },
      create: { ...spec, lastPrice: m.initialPrice },
      update: spec,
    });
    if (engine) {
      // 种子里没写锚点时，更新不碰它：管理面板"设为新基准价"写进去的锚点重启后仍然有效
      const { meanReversionTarget, dynamics, ...base } = engine;
      // 种子里去掉 dynamics = 退回旧模型（显式写 NULL，而不是保留库里的旧值）
      const rest = { ...base, dynamics: dynamics ?? Prisma.DbNull };
      await db.marketEngineConfig.upsert({
        where: { marketId: market.id },
        create: { marketId: market.id, ...rest, meanReversionTarget: meanReversionTarget ?? null },
        update: meanReversionTarget === undefined ? rest : { ...rest, meanReversionTarget },
      });
    }
  }
  return items.length;
}
