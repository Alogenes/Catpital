import { D, type QuestProgress } from '@catpital/shared';
import { fmtCompact as fmtCompactRaw, fmtPct } from './format';

/** 任务里的金额用简写，整数不带 .00（500K 而不是 500.00K） */
const fmtCompact = (v: string) => fmtCompactRaw(v).replace(/\.00(?=[KMB]?$)/, '');

/** 倒计时：3天 04:05:06 / 04:05:06 */
export function fmtCountdown(ms: number, t: (k: string, o?: Record<string, unknown>) => string) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const hh = String(Math.floor((s % 86400) / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return d > 0 ? t('quests.countdownDays', { d, time: `${hh}:${mm}:${ss}` }) : `${hh}:${mm}:${ss}`;
}

/** 进度文案与比例（成交额按金额、收益率按百分比，其余按次数） */
export function questProgressView(q: QuestProgress) {
  const cur = D(q.current);
  const target = D(q.target);
  // 收益率任务的"当前值"是最佳单笔收益率，可能是负数：进度条按 0 算
  const ratio = target.gt(0) ? Math.max(0, Math.min(1, cur.div(target).toNumber())) : 1;
  if (q.kind === 'volume') return { ratio, text: `${fmtCompact(q.current)} / ${fmtCompact(q.target)}` };
  // 收益率 / 亏损比例：按百分比显示（亏损任务的当前值是"已经亏到的最大比例"）
  if (q.kind === 'roe' || q.kind === 'lossRoe') return { ratio, text: `${fmtPct(cur.gt(0) ? q.current : '0', 1, false)} / ${fmtPct(q.target, 0, false)}` };
  return { ratio, text: `${cur.gt(target) ? q.target : q.current} / ${q.target}` };
}

/** 任务描述里的参数（目标值按类型格式化） */
export function questVars(q: QuestProgress) {
  const target = q.kind === 'volume' ? fmtCompact(q.target) : q.kind === 'roe' || q.kind === 'lossRoe' ? fmtPct(q.target, 0, false) : q.target;
  return { code: q.market, target, param: q.param ?? '' };
}
