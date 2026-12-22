/**
 * 限时活动：圣诞任务（每个市场一个任务，全部完成可在新年领取大礼包）。
 *
 * 任务进度不单独存库，而是由服务端按活动时间窗口内的成交 / 平仓记录实时算出来
 * （订单和仓位记录不会被清理，所以完成状态是"粘住"的）。前后端共用这一份定义。
 */

/** 时间一律用 UTC 时刻；活动按马德里时间（UTC+1）划日子 */
export const XMAS_EVENT = {
  id: 'xmas-2026',
  /** 2026-12-21 00:00（马德里）起的操作才计入 */
  startsAt: '2026-12-20T23:00:00.000Z',
  /** 截止：2026-12-31 24:00（马德里），之后的操作不再计入 */
  endsAt: '2026-12-31T23:00:00.000Z',
  /** 新年礼包开放时间（跨年那一刻） */
  giftAt: '2026-12-31T23:00:00.000Z',
  /** 活动入口在这之后自动隐藏 */
  hiddenAt: '2027-01-07T23:00:00.000Z',
} as const;

export type QuestKind =
  /** 盈利平仓 N 次 */
  | 'profitClose'
  /** 连续盈利平仓 N 次（中间亏一笔或被强平就清零；进度 = 活动期间的最长连胜） */
  | 'profitStreak'
  /**
   * 单笔亏损：自己平仓（被强平不算）时亏掉投入本金的比例 ≥ target（0.5 = 亏 50%）；
   * param = 仓位杠杆上限（不填则不限）。进度 = 符合条件的最大单笔亏损比例
   */
  | 'lossRoe'
  /** 做空并盈利平仓 N 次 */
  | 'shortProfit'
  /** 止盈单被触发 N 次 */
  | 'takeProfit'
  /** 止损单被触发 N 次 */
  | 'stopLoss'
  /** 限价单作为挂单方（maker）成交 N 次 */
  | 'makerFill'
  /** 持仓满 param 分钟后平仓（未被强平）N 次 */
  | 'holdMinutes'
  /** 累计成交额达到 target */
  | 'volume'
  /** 单笔平仓收益率达到 target（0.1 = 10%） */
  | 'roe'
  /** 多单、空单各盈利平仓至少一笔（target = 2） */
  | 'bothSides'
  /** 成交 N 笔订单 */
  | 'trades'
  /** 用不低于 param 倍的杠杆开仓并安全平仓（未被强平）N 次 */
  | 'leverageClose'
  /** 完成 N 次完整的开仓 → 平仓 */
  | 'roundTrips';

export interface QuestDef {
  /** 稳定 ID（文案 key：quests.items.<id>.title / desc） */
  id: string;
  market: string;
  kind: QuestKind;
  /** 目标值（十进制字符串）：次数 / 金额 / 收益率 */
  target: string;
  /** 附加参数：holdMinutes 的分钟数、leverageClose 的最低杠杆、lossRoe 的最高杠杆 */
  param?: string;
}

/** 每个市场一个任务；市场不存在（已下架等）的任务不会出现在列表里，也不计入"全部完成" */
export const XMAS_QUESTS: readonly QuestDef[] = [
  { id: 'meow-streak', market: 'MEOW', kind: 'profitStreak', target: '3' },
  { id: 'woof-short', market: 'WOOF', kind: 'shortProfit', target: '3' },
  // 亏损任务：杠杆有上限，靠高杠杆"秒亏"做不到，得真扛住一段逆向行情再自己平仓
  { id: 'fih-loss', market: 'FIH', kind: 'lossRoe', target: '0.5', param: '5' },
  { id: 'btc-maker', market: 'BTC', kind: 'makerFill', target: '3' },
  { id: 'eurusd-hold', market: 'EURUSD', kind: 'holdMinutes', target: '1', param: '180' },
  { id: 'nvda-volume', market: 'NVDA', kind: 'volume', target: '500000' },
  { id: 'amd-roe', market: 'AMD', kind: 'roe', target: '0.5' },
  { id: 'intc-both', market: 'INTC', kind: 'bothSides', target: '2' },
  { id: 'san-loss', market: 'SAN', kind: 'lossRoe', target: '0.15', param: '5' },
  { id: 'bbva-trades', market: 'BBVA', kind: 'trades', target: '20' },
  { id: 'itx-leverage', market: 'ITX', kind: 'leverageClose', target: '3', param: '5' },
  { id: 'ibe-loss', market: 'IBE', kind: 'lossRoe', target: '0.12', param: '4' },
  { id: 'tef-roundtrip', market: 'TEF', kind: 'roundTrips', target: '8' },
];

/** 服务端返回的单个任务进度 */
export interface QuestProgress {
  id: string;
  market: string;
  kind: QuestKind;
  /** 当前进度（十进制字符串；roe 为最高单笔收益率，lossRoe 为最大单笔亏损比例，profitStreak 为最长连胜） */
  current: string;
  target: string;
  param?: string;
  done: boolean;
}

export type QuestPhase =
  /** 活动未开始 */
  | 'upcoming'
  /** 进行中 */
  | 'active'
  /** 已截止 */
  | 'ended';

export interface QuestBoard {
  event: typeof XMAS_EVENT;
  phase: QuestPhase;
  /** 服务端当前时间（前端倒计时以此校准） */
  now: string;
  quests: QuestProgress[];
  completed: number;
  total: number;
  /** 全部完成（截止前完成才算） */
  allDone: boolean;
  /**
   * 礼包状态：
   *   locked-time   时间未到（任务可能已经做完）
   *   locked-tasks  时间到了但任务没在截止前做完
   *   preparing     有资格领取，礼包还在准备中（目前是占位）
   */
  gift: 'locked-time' | 'locked-tasks' | 'preparing';
}

/** 管理面板：所有参与玩家的任务进度 */
export interface QuestOverview {
  phase: QuestPhase;
  now: string;
  /** 当前在架市场对应的任务（顺序与玩家任务页一致） */
  quests: Array<Pick<QuestProgress, 'id' | 'market' | 'kind' | 'target' | 'param'>>;
  total: number;
  /** 每个任务有多少人完成 */
  doneCount: Record<string, number>;
  /** 全部完成的人数 */
  allDone: number;
  /** 活动期间在任务市场有过成交的玩家；完成数多的在前，其次按整体进度 */
  users: Array<{
    id: string;
    username: string;
    globalName: string | null;
    completed: number;
    allDone: boolean;
    /** 整体进度 0–1（各任务进度比例的平均，单个任务最多算 1） */
    score: number;
    /** 活动期间最后一笔成交的时间（毫秒） */
    lastActiveAt: number;
    quests: QuestProgress[];
  }>;
}

export function questPhase(now: Date): QuestPhase {
  const t = now.getTime();
  if (t < Date.parse(XMAS_EVENT.startsAt)) return 'upcoming';
  if (t < Date.parse(XMAS_EVENT.endsAt)) return 'active';
  return 'ended';
}

/** 活动入口是否显示（开始前也显示预告，结束一周后隐藏） */
export function questEventVisible(now: Date): boolean {
  return now.getTime() < Date.parse(XMAS_EVENT.hiddenAt);
}

export function giftState(now: Date, allDone: boolean): QuestBoard['gift'] {
  if (now.getTime() < Date.parse(XMAS_EVENT.giftAt)) return 'locked-time';
  return allDone ? 'preparing' : 'locked-tasks';
}
