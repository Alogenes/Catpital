import {
  D,
  type Decimal,
  type QuestBoard,
  type QuestDef,
  type QuestOverview,
  type QuestProgress,
  XMAS_EVENT,
  XMAS_QUESTS,
  ZERO,
  dmax,
  giftState,
  questPhase,
} from '@catpital/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { fromDb, fromDbOpt } from '../lib/dec.js';

interface MarketLookup {
  byCode(code: string): { id: string; code: string } | undefined;
}

export type QuestOrderRow = {
  userId: string;
  marketId: string;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  source: 'USER' | 'TAKE_PROFIT' | 'STOP_LOSS' | 'LIQUIDATION';
  liquidity: 'MAKER' | 'TAKER' | null;
  fillPrice: Prisma.Decimal | null;
  closedQuantity: Prisma.Decimal;
  openedQuantity: Prisma.Decimal;
  realizedPnl: Prisma.Decimal | null;
  realizedRoe: Prisma.Decimal | null;
  filledAt: Date | null;
  /** 成交所属仓位的（有效）杠杆，亏损任务按它判断杠杆上限 */
  position: { leverage: Prisma.Decimal } | null;
};
export type QuestPositionRow = {
  userId: string;
  marketId: string;
  side: 'LONG' | 'SHORT';
  status: 'OPEN' | 'CLOSED' | 'LIQUIDATED';
  openedAt: Date;
  closedAt: Date | null;
  leverage: Prisma.Decimal;
};

/**
 * 圣诞任务进度：按活动窗口内（startsAt ≤ t < endsAt）的成交与平仓记录实时计算，不另外存库。
 * 只读查询，不改动任何交易数据，也不会反过来影响行情。
 */
export class QuestService {
  constructor(
    private readonly db: PrismaClient,
    private readonly markets: MarketLookup,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** 当前在架市场对应的任务（市场不存在的任务不展示、不计入） */
  activeQuests(): Array<QuestDef & { marketId: string }> {
    return XMAS_QUESTS.flatMap((q) => {
      const m = this.markets.byCode(q.market);
      return m ? [{ ...q, marketId: m.id }] : [];
    });
  }

  async board(userId: string): Promise<QuestBoard> {
    const now = this.clock();
    const quests = this.activeQuests();
    const { orders, positions } = await this.rows(quests, now, userId);
    const progress = progressOf(quests, orders, positions);
    const completed = progress.filter((p) => p.done).length;
    const allDone = progress.length > 0 && completed === progress.length;
    return {
      event: XMAS_EVENT,
      phase: questPhase(now),
      now: now.toISOString(),
      quests: progress,
      completed,
      total: progress.length,
      allDone,
      gift: giftState(now, allDone),
    };
  }

  /**
   * 管理面板：活动期间在任务市场有过成交的所有玩家的进度。
   * 一次查出窗口内全部成交 / 平仓再按人分组，不按人逐个查库。
   */
  async overview(): Promise<QuestOverview> {
    const now = this.clock();
    const quests = this.activeQuests();
    const { orders, positions } = await this.rows(quests, now);
    const ordersBy = groupBy(orders, (o) => o.userId);
    const positionsBy = groupBy(positions, (p) => p.userId);
    const ids = [...ordersBy.keys()];
    const people = ids.length ? await this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, globalName: true } }) : [];

    const users = people.map((u) => {
      const own = ordersBy.get(u.id) ?? [];
      const progress = progressOf(quests, own, positionsBy.get(u.id) ?? []);
      const completed = progress.filter((p) => p.done).length;
      const score = progress.length ? progress.reduce((acc, p) => acc + ratioOf(p), 0) / progress.length : 0;
      return {
        id: u.id,
        username: u.username,
        globalName: u.globalName,
        completed,
        allDone: progress.length > 0 && completed === progress.length,
        score: Math.round(score * 1000) / 1000,
        lastActiveAt: own.reduce((t, o) => Math.max(t, o.filledAt?.getTime() ?? 0), 0),
        quests: progress,
      };
    });
    users.sort((a, b) => b.completed - a.completed || b.score - a.score || b.lastActiveAt - a.lastActiveAt);

    return {
      phase: questPhase(now),
      now: now.toISOString(),
      quests: quests.map((q) => ({ id: q.id, market: q.market, kind: q.kind, target: q.target, ...(q.param ? { param: q.param } : {}) })),
      total: quests.length,
      doneCount: Object.fromEntries(quests.map((q) => [q.id, users.filter((u) => u.quests.some((p) => p.id === q.id && p.done)).length])),
      allDone: users.filter((u) => u.allDone).length,
      users,
    };
  }

  /** 活动窗口内（startsAt ≤ t < min(endsAt, now)）任务市场的成交与平仓；不传 userId = 所有人 */
  private async rows(quests: Array<{ marketId: string }>, now: Date, userId?: string): Promise<{ orders: QuestOrderRow[]; positions: QuestPositionRow[] }> {
    const from = new Date(XMAS_EVENT.startsAt);
    const to = new Date(Math.min(Date.parse(XMAS_EVENT.endsAt), now.getTime() + 1));
    const marketIds = [...new Set(quests.map((q) => q.marketId))];
    if (now.getTime() < from.getTime() || marketIds.length === 0) return { orders: [], positions: [] };
    const who = userId ? { userId } : {};
    const [orders, positions] = await Promise.all([
      this.db.order.findMany({
        where: { ...who, status: 'FILLED', marketId: { in: marketIds }, filledAt: { gte: from, lt: to } },
        select: {
          userId: true,
          marketId: true,
          side: true,
          type: true,
          source: true,
          liquidity: true,
          fillPrice: true,
          closedQuantity: true,
          openedQuantity: true,
          realizedPnl: true,
          realizedRoe: true,
          filledAt: true,
          position: { select: { leverage: true } },
        },
      }),
      this.db.position.findMany({
        where: { ...who, marketId: { in: marketIds }, closedAt: { gte: from, lt: to } },
        select: { userId: true, marketId: true, side: true, status: true, openedAt: true, closedAt: true, leverage: true },
      }),
    ]);
    return { orders, positions };
  }
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

function progressOf(quests: Array<QuestDef & { marketId: string }>, orders: QuestOrderRow[], positions: QuestPositionRow[]): QuestProgress[] {
  return quests.map((q) =>
    evaluate(
      q,
      orders.filter((o) => o.marketId === q.marketId),
      positions.filter((p) => p.marketId === q.marketId),
    ),
  );
}

/** 单个任务的进度比例 0–1（做完算 1） */
function ratioOf(p: QuestProgress): number {
  if (p.done) return 1;
  const target = Number(p.target);
  return target > 0 ? Math.min(1, Math.max(0, Number(p.current) / target)) : 0;
}

const hasClose = (o: QuestOrderRow) => fromDb(o.closedQuantity).gt(0);
/** 自己平掉的仓（止盈 / 止损 / 手动都算；被强平的不算） */
const isClose = (o: QuestOrderRow) => hasClose(o) && o.source !== 'LIQUIDATION';
const pnlOf = (o: QuestOrderRow) => fromDbOpt(o.realizedPnl) ?? ZERO;
/** 杠杆比较留一点余量：选 5x 开的仓，按保证金反算的有效杠杆可能是 5.00000001 */
const LEV_SLACK = D('0.0001');

/** 单个任务的进度（纯函数，方便单测） */
export function evaluate(q: QuestDef, orders: QuestOrderRow[], positions: QuestPositionRow[]): QuestProgress {
  const target = D(q.target);
  let current: Decimal = ZERO;
  switch (q.kind) {
    case 'profitClose':
      current = D(orders.filter((o) => isClose(o) && pnlOf(o).gt(0)).length);
      break;
    case 'profitStreak': {
      // 按成交时间排：盈利平仓 +1；亏损 / 不赚不亏 / 被强平都清零。进度取活动期间的最长连胜
      const closes = orders.filter(hasClose).sort((a, b) => (a.filledAt?.getTime() ?? 0) - (b.filledAt?.getTime() ?? 0));
      let streak = 0;
      let best = 0;
      for (const o of closes) {
        streak = o.source !== 'LIQUIDATION' && pnlOf(o).gt(0) ? streak + 1 : 0;
        best = Math.max(best, streak);
      }
      current = D(best);
      break;
    }
    case 'lossRoe': {
      const maxLev = q.param ? D(q.param).plus(LEV_SLACK) : null;
      current = orders
        .filter((o) => isClose(o) && (!maxLev || (o.position !== null && fromDb(o.position.leverage).lte(maxLev))))
        .reduce((worst, o) => dmax(worst, (fromDbOpt(o.realizedRoe) ?? ZERO).neg()), ZERO);
      break;
    }
    case 'shortProfit':
      // 平空 = 买入成交里的平仓部分
      current = D(orders.filter((o) => isClose(o) && o.side === 'BUY' && pnlOf(o).gt(0)).length);
      break;
    case 'takeProfit':
      current = D(orders.filter((o) => o.source === 'TAKE_PROFIT').length);
      break;
    case 'stopLoss':
      current = D(orders.filter((o) => o.source === 'STOP_LOSS').length);
      break;
    case 'makerFill':
      current = D(orders.filter((o) => o.type === 'LIMIT' && o.liquidity === 'MAKER').length);
      break;
    case 'trades':
      current = D(orders.filter((o) => o.source !== 'LIQUIDATION').length);
      break;
    case 'volume':
      current = orders.reduce((acc, o) => {
        if (o.source === 'LIQUIDATION' || o.fillPrice == null) return acc;
        return acc.plus(fromDb(o.fillPrice).mul(fromDb(o.closedQuantity).plus(fromDb(o.openedQuantity))));
      }, ZERO);
      break;
    case 'roe':
      current = orders
        .filter(isClose)
        .reduce((best, o) => dmax(best, fromDbOpt(o.realizedRoe) ?? ZERO), ZERO);
      break;
    case 'holdMinutes': {
      const minMs = Number(q.param ?? '0') * 60_000;
      current = D(positions.filter((p) => p.status === 'CLOSED' && p.closedAt && p.closedAt.getTime() - p.openedAt.getTime() >= minMs).length);
      break;
    }
    case 'leverageClose': {
      const minLev = D(q.param ?? '1').minus(LEV_SLACK);
      current = D(positions.filter((p) => p.status === 'CLOSED' && fromDb(p.leverage).gte(minLev)).length);
      break;
    }
    case 'roundTrips':
      current = D(positions.filter((p) => p.status === 'CLOSED').length);
      break;
    case 'bothSides': {
      // 卖出平仓 = 平多，买入平仓 = 平空；两边各有一笔盈利才算
      const sides = new Set(orders.filter((o) => isClose(o) && pnlOf(o).gt(0)).map((o) => o.side));
      current = D(sides.size);
      break;
    }
  }
  return {
    id: q.id,
    market: q.market,
    kind: q.kind,
    current: current.toFixed(),
    target: q.target,
    ...(q.param ? { param: q.param } : {}),
    done: current.gte(target),
  };
}
