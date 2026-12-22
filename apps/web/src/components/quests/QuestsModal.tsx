import { type QuestBoard, XMAS_EVENT } from '@catpital/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { MAX_PICKED_MARKETS, visibleMarkets } from '../../lib/marketPicks';
import { fmtCountdown, questProgressView, questVars } from '../../lib/quests';
import { sound } from '../../lib/sound';
import { useMarkets } from '../../stores/markets';
import { serverNow, useQuests } from '../../stores/quests';
import { useSettings } from '../../stores/settings';
import { Modal } from '../common/Modal';
import { RegionBadge, codeLabel, mascotOf } from '../layout/MarketTabs';

/** 每秒刷新一次的"现在"（服务器时间） */
function useNow(stepMs = 1000) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return now;
}

export function QuestsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const board = useQuests((s) => s.board);
  const load = useQuests((s) => s.load);
  const markets = useMarkets((s) => s.list);
  const select = useMarkets((s) => s.select);
  const now = useNow();

  // 打开时刷新一次进度
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const go = (code: string) => {
    sound.play('click');
    const picked = visibleMarkets(useMarkets.getState().list, useSettings.getState().markets).map((m) => m.code);
    // 没在行情栏里的市场（比如默认不显示的美股 / 西班牙股票）：还有空位就顺手加进去
    if (!picked.includes(code) && picked.length < MAX_PICKED_MARKETS) useSettings.getState().update({ markets: [...picked, code] });
    select(code);
    onClose();
  };

  const deadline = Date.parse(XMAS_EVENT.endsAt);
  const starts = Date.parse(XMAS_EVENT.startsAt);
  const deadlineText = new Date(deadline - 1).toLocaleString(i18n.language, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <Modal open={open} onClose={onClose} className="max-w-lg">
      <div className="relative overflow-hidden p-4 sm:p-5" data-testid="quests-modal">
        {/* 顶部挂一串小彩灯 */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-candy-grape/25 to-transparent" />
        <div className="relative mb-1 flex items-center gap-2">
          <h2 className="mr-auto text-lg font-black">🎄 {t('quests.title')}</h2>
          {board && (
            <span className="rounded-full bg-ink-800 px-2.5 py-0.5 font-mono text-xs font-black text-candy-sun" data-testid="quests-count">
              {board.completed} / {board.total}
            </span>
          )}
          <button className="chip" onClick={onClose} aria-label={t('settings.close')}>
            ✕
          </button>
        </div>
        <p className="relative text-xs text-ink-300">{t('quests.subtitle', { deadline: deadlineText, total: board?.total ?? '…' })}</p>
        <p className="relative mt-1 text-xs font-bold text-candy-sun" data-testid="quests-countdown">
          {now < starts
            ? `⏳ ${t('quests.startsIn', { time: fmtCountdown(starts - now, t) })}`
            : now < deadline
              ? `⏳ ${t('quests.countdown', { time: fmtCountdown(deadline - now, t) })}`
              : `🏁 ${t('quests.ended')}`}
        </p>

        <GiftBox board={board} now={now} />

        {!board ? (
          <p className="py-6 text-center text-sm text-ink-400">{t('app.loading')}</p>
        ) : (
          <ul className="mt-2 space-y-2" data-testid="quests-list">
            {board.quests.map((q) => {
              const m = markets.find((x) => x.code === q.market);
              const { ratio, text } = questProgressView(q);
              const closed = m ? !m.open || m.status !== 'ACTIVE' : false;
              return (
                <li
                  key={q.id}
                  className={`flex items-center gap-2.5 rounded-2xl border-2 px-2.5 py-2 ${
                    q.done ? 'border-candy-mint/50 bg-candy-mint/10' : 'border-ink-700/70 bg-ink-850/80'
                  }`}
                  data-testid={`quest-${q.id}`}
                >
                  <span className="relative shrink-0 text-2xl">
                    {mascotOf(q.market, m?.kind)}
                    {q.done && <span className="absolute -bottom-1 -right-1 rounded-full bg-candy-mint px-1 text-[10px] font-black leading-4 text-ink-950">✓</span>}
                  </span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="flex items-center gap-1.5 text-sm font-extrabold">
                      <span className="truncate">{t(`quests.items.${q.id}.title`)}</span>
                      <span className="shrink-0 rounded-full bg-ink-800 px-1.5 py-px font-mono text-[10px] font-bold text-ink-300">
                        {codeLabel(q.market, m?.kind)}
                      </span>
                      {m && <RegionBadge market={m} className="shrink-0" />}
                      {closed && !q.done && <span className="shrink-0 text-[10px] text-ink-400">💤 {t('market.closed')}</span>}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-ink-400">{t(`quests.items.${q.id}.desc`, { ...questVars(q), code: codeLabel(q.market, m?.kind) })}</span>
                    <span className="mt-1 flex items-center gap-2">
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-800">
                        <span
                          className={`block h-full rounded-full ${q.done ? 'bg-candy-mint' : 'bg-gradient-to-r from-candy-grape to-candy-sun'}`}
                          style={{ width: `${Math.round(ratio * 100)}%` }}
                        />
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-300">{text}</span>
                    </span>
                  </span>
                  {q.done ? (
                    <span className="shrink-0 text-xs font-black text-candy-mint">{t('quests.done')}</span>
                  ) : (
                    board.phase === 'active' &&
                    m && (
                      <button
                        className="arcade-btn shrink-0 border-[rgb(var(--grape-deep))] bg-candy-grape px-2.5 py-1.5 text-xs text-white"
                        onClick={() => go(q.market)}
                        data-testid={`quest-go-${q.id}`}
                      >
                        {t('quests.go')}
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-center text-[10px] text-ink-500">{t('quests.note')}</p>
      </div>
    </Modal>
  );
}

type GiftState = QuestBoard['gift'];

/**
 * 新年大礼包（占位）：看起来就摆在那里、可以点，但在时间到之前 / 任务没做完时打不开——
 * 点一下会摇一摇并冒出提示。礼包本身还没做好，有资格时也只显示"正在打包"。
 */
function GiftBox({ board, now }: { board: QuestBoard | null; now: number }) {
  const { t } = useTranslation();
  const [shakeKey, setShakeKey] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [bubble, setBubble] = useState<string | null>(null);

  useEffect(() => {
    if (!shaking) return;
    const id = setTimeout(() => setShaking(false), 650);
    return () => clearTimeout(id);
  }, [shaking, shakeKey]);

  useEffect(() => {
    if (!bubble) return;
    const id = setTimeout(() => setBubble(null), 3800);
    return () => clearTimeout(id);
  }, [bubble, shakeKey]);

  const giftAt = Date.parse(XMAS_EVENT.giftAt);
  const missing = board ? board.total - board.completed : 0;
  const ready = board?.gift === 'preparing';

  const message = (state: GiftState) => {
    if (state === 'locked-time') {
      return missing > 0
        ? t('quests.gift.lockedTimeMissing', { n: missing, time: fmtCountdown(giftAt - now, t) })
        : t('quests.gift.lockedTime', { time: fmtCountdown(giftAt - now, t) });
    }
    if (state === 'locked-tasks') return t('quests.gift.lockedTasks');
    return t('quests.gift.preparing');
  };

  const tap = async () => {
    setShakeKey((k) => k + 1);
    setShaking(true);
    sound.play(ready ? 'win' : 'error');
    let state: GiftState = board?.gift ?? 'locked-time';
    try {
      // 以服务端为准（目前礼包还是占位，接口只返回状态、不发放任何东西）
      state = (await api.post<{ gift: GiftState }>('/quests/gift/open')).gift;
    } catch {
      /* 网络失败就用本地状态 */
    }
    setBubble(message(state));
  };

  return (
    <div className="relative mx-auto mb-2 mt-3 flex w-full flex-col items-center" data-testid="gift-box">
      <AnimatePresence>
        {bubble && (
          <motion.div
            key={bubble + shakeKey}
            initial={{ opacity: 0, y: 6, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4 }}
            className="absolute bottom-[calc(100%-14px)] z-10 max-w-[92%] rounded-2xl border border-ink-600 bg-ink-800 px-3 py-2 text-center text-xs font-bold text-ink-100 shadow-[0_4px_0_0_rgba(0,0,0,0.35)]"
            data-testid="gift-bubble"
          >
            {bubble}
            <span className="absolute -bottom-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 border-b border-r border-ink-600 bg-ink-800" />
          </motion.div>
        )}
      </AnimatePresence>

      <button
        type="button"
        onClick={() => void tap()}
        className="group relative h-[132px] w-[150px] cursor-pointer select-none outline-none"
        aria-label={t('quests.gift.title')}
        data-testid="gift-open"
      >
        {/* 金色光晕 */}
        <span className="absolute inset-0 -z-0 rounded-full bg-[radial-gradient(circle,rgba(255,209,102,0.45),transparent_65%)] blur-md transition-opacity group-hover:opacity-100" />
        <span key={shakeKey} className={`absolute inset-0 ${shaking ? 'animate-giftShake' : 'animate-giftFloat'}`}>
          {/* 盒身 */}
          <span className="absolute bottom-1 left-[22px] h-[72px] w-[106px] overflow-hidden rounded-b-xl rounded-t-md bg-gradient-to-b from-[#e34a63] to-[#a8213b] shadow-[0_6px_0_0_rgba(0,0,0,0.35)]">
            <span className="gift-sheen absolute inset-0" />
            {/* 竖丝带 */}
            <span className="absolute inset-y-0 left-1/2 w-4 -translate-x-1/2 bg-gradient-to-b from-[#ffe08a] to-[#e0a92f]" />
          </span>
          {/* 盖子 */}
          <span className="absolute bottom-[70px] left-[14px] h-[24px] w-[122px] rounded-lg bg-gradient-to-b from-[#f05a73] to-[#c32d48] shadow-[0_3px_0_0_rgba(0,0,0,0.3)]">
            <span className="absolute inset-y-0 left-1/2 w-4 -translate-x-1/2 bg-gradient-to-b from-[#fff2b3] to-[#e9b23c]" />
          </span>
          {/* 蝴蝶结 */}
          <span className="absolute bottom-[90px] left-1/2 h-0 w-0">
            <span className="absolute -left-[30px] -top-[22px] h-[24px] w-[30px] -rotate-[20deg] rounded-[60%_40%_40%_60%] border-[5px] border-[#f2c14e] bg-[#ffd966]/30" />
            <span className="absolute -top-[22px] left-0 h-[24px] w-[30px] rotate-[20deg] rounded-[40%_60%_60%_40%] border-[5px] border-[#f2c14e] bg-[#ffd966]/30" />
            <span className="absolute -left-[7px] -top-[14px] h-[14px] w-[14px] rounded-full bg-[#ffd966] shadow-[0_0_0_2px_#e0a92f]" />
          </span>
          {/* 锁 / 星光 */}
          <span
            className={`absolute bottom-0 right-[10px] flex h-8 w-8 items-center justify-center rounded-full border-2 border-ink-950 text-base shadow-[0_3px_0_0_rgba(0,0,0,0.35)] ${
              ready ? 'bg-candy-sun' : 'bg-ink-800'
            }`}
          >
            {ready ? '✨' : '🔒'}
          </span>
        </span>
      </button>

      <div className="mt-1 flex items-center gap-2 text-xs font-bold">
        <span className="text-ink-100">🎁 {t('quests.gift.title')}</span>
        <span className="text-ink-400">·</span>
        <span className="text-candy-sun" data-testid="gift-status">
          {board?.gift === 'preparing'
            ? t('quests.gift.statusPreparing')
            : board?.gift === 'locked-tasks'
              ? t('quests.gift.statusExpired')
              : t('quests.gift.statusOpensIn', { time: fmtCountdown(giftAt - now, t) })}
        </span>
      </div>
      {board && (
        <div className="mt-1.5 h-2 w-56 overflow-hidden rounded-full bg-ink-800" title={t('quests.progress', { done: board.completed, total: board.total })}>
          <div
            className="h-full rounded-full bg-gradient-to-r from-candy-mint via-candy-sun to-candy-grape transition-[width] duration-700"
            style={{ width: `${board.total ? Math.round((board.completed / board.total) * 100) : 0}%` }}
          />
        </div>
      )}
      <span className="mt-1 text-[10px] text-ink-400">{t('quests.gift.tap')}</span>
    </div>
  );
}
