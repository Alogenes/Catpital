import { D, netWorth, questEventVisible } from '@catpital/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSettledValue } from '../../lib/rolling';
import { sound } from '../../lib/sound';
import { type WsStatus, realtime } from '../../lib/ws';
import { useMarkets } from '../../stores/markets';
import { OPEN_QUESTS_EVENT, serverNow, useQuests } from '../../stores/quests';
import { useSession } from '../../stores/session';
import { ResumeHistoryModal } from '../bankruptcy/ResumeHistoryModal';
import { LeaderboardModal } from '../leaderboard/LeaderboardModal';
import { MarketPickerModal } from './MarketPickerModal';
import { Avatar } from '../common/Avatar';
import { QuestsModal } from '../quests/QuestsModal';
import { OPEN_SHOP_EVENT } from '../shop/openShop';
import { SantaHat, XmasLights } from '../xmas/Decor';
import { WalletPill } from './WalletPill';

// 管理面板单独打包，只有白名单用户点开时才下载
const AdminPanel = lazy(() => import('../admin/AdminPanel'));
// 兑换商店同样按需加载
const ExchangeShop = lazy(() => import('../shop/ExchangeShop'));

type Modal = 'leaderboard' | 'history' | 'markets' | 'panel' | 'shop' | 'quests';

export function TopBar({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const user = useSession((s) => s.user);
  const balance = useSession((s) => s.balance);
  const locked = useSession((s) => s.locked);
  const generation = useSession((s) => s.generation);
  const positions = useSession((s) => s.positions);
  const prices = useMarkets((s) => s.prices);
  const [ws, setWs] = useState<WsStatus>('connecting');
  const [modal, setModal] = useState<null | Modal>(null);
  const questBoard = useQuests((s) => s.board);
  // 限时活动入口：活动结束一周后自动隐藏
  const questsVisible = questEventVisible(new Date(serverNow()));
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  // 点菜单外任意处关闭（header 有 backdrop-filter，内部 fixed 遮罩只能盖住 header，所以用文档级监听）
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [menuOpen]);
  useEffect(() => realtime.onStatus(setWs), []);
  // 其它地方（破产冷却提示等）可以通过事件打开兑换商店
  useEffect(() => {
    const onOpen = () => setModal('shop');
    window.addEventListener(OPEN_SHOP_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SHOP_EVENT, onOpen);
  }, []);
  // 圣诞任务：图表上的任务小标签等可以通过事件打开任务页
  useEffect(() => {
    const onOpen = () => setModal('quests');
    window.addEventListener(OPEN_QUESTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_QUESTS_EVENT, onOpen);
  }, []);
  // 登录后拉一次任务进度（之后成交时由实时推送触发刷新）
  useEffect(() => {
    if (user?.id) void useQuests.getState().load();
  }, [user?.id]);

  // 净值实时按最新价计算（同后端公式：B + locked + Σ(M + uPnL)）
  const nw = useMemo(
    () =>
      netWorth({
        balance: D(balance),
        locked: D(locked),
        positions: Object.values(positions).map((p) => ({
          side: p.side,
          quantity: D(p.quantity),
          entryPrice: D(p.entryPrice),
          margin: D(p.margin),
          markPrice: D(prices[p.market]?.price ?? p.entryPrice),
        })),
      }),
    [balance, locked, positions, prices],
  );
  // 去抖后的净值：吸收持仓/钱包事件到达先后造成的瞬时偏差
  const nwSettled = useSettledValue(nw.toDecimalPlaces(2).toFixed());
  const inDebt = D(balance).lt(0);
  const open = (m: Modal) => {
    sound.play('click');
    setModal(m);
  };

  const navBtn =
    'arcade-btn flex items-center gap-1.5 border-ink-950/60 bg-ink-800 px-3.5 py-1.5 text-sm text-ink-100 hover:-translate-y-0.5 hover:bg-ink-700';

  return (
    <header ref={headerRef} className="bento relative z-[100] flex items-center gap-2 px-2.5 py-1.5 md:gap-3 md:px-4 md:py-2">
      <XmasLights />
      <div className="flex shrink-0 items-center gap-2">
        <span className="relative animate-bob text-xl md:text-2xl">
          🐱
          <SantaHat className="-left-[3px] -top-[11px] h-[18px] w-[24px] -rotate-12 md:-top-[13px] md:h-[21px] md:w-[28px]" />
        </span>
        <span className="hidden text-lg font-black tracking-wide md:inline">
          Cat<span className="bg-gradient-to-r from-candy-sun to-candy-pink bg-clip-text text-transparent">pital</span>
        </span>
        <span
          className={`h-2 w-2 rounded-full md:ml-1 md:h-2.5 md:w-2.5 ${ws === 'open' ? 'bg-candy-mint' : ws === 'connecting' ? 'animate-pulse bg-candy-sun' : 'animate-pulse bg-blood'}`}
          title={ws === 'open' ? t('app.online') : t('app.offline')}
        />
      </div>

      {/* 中间：排行榜 / 人生履历（手机端收进汉堡菜单） */}
      <nav className="hidden min-w-0 flex-1 items-center justify-center gap-2 md:flex">
        <button className={navBtn} onClick={() => open('leaderboard')} data-testid="open-leaderboard">
          🏆 <span className="hidden xl:inline">{t('nav.leaderboard')}</span>
        </button>
        <button className={navBtn} onClick={() => open('history')} data-testid="open-history">
          📜 <span className="hidden xl:inline">{t('nav.history')}</span>
        </button>
        <button className={navBtn} onClick={() => open('markets')} data-testid="open-markets">
          📊 <span className="hidden xl:inline">{t('nav.markets')}</span>
        </button>
        {questsVisible && (
          <button className={`${navBtn} relative`} onClick={() => open('quests')} data-testid="open-quests">
            🎄 <span className="hidden xl:inline">{t('quests.nav')}</span>
            {questBoard && (
              <span
                className={`absolute -right-2 -top-2 rounded-full border-2 border-ink-950 px-1.5 font-mono text-[10px] font-black leading-4 ${
                  questBoard.allDone ? 'bg-candy-mint text-ink-950' : 'bg-candy-grape text-white'
                }`}
              >
                {questBoard.completed}/{questBoard.total}
              </span>
            )}
          </button>
        )}
        {user?.panel && (
          <button className={navBtn} onClick={() => open('panel')} data-testid="open-panel">
            🛠 <span className="hidden xl:inline">{t('nav.admin')}</span>
          </button>
        )}
      </nav>

      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 md:flex-none md:gap-2.5">
        <WalletPill icon="💰" label={t('wallet.netWorth')} value={nwSettled} mode="netWorth" glow="sun" danger={D(nwSettled).lte(0)} testId="net-worth" />
        {/* 点击可用余额 → 兑换商店（像网游的"+"充值按钮） */}
        <button
          type="button"
          onClick={() => open('shop')}
          className="group relative min-w-0 rounded-xl text-left md:rounded-2xl"
          title={t('shop.open')}
          data-testid="open-shop"
        >
          <WalletPill
            icon="🪙"
            label={t('wallet.balance')}
            value={D(balance).toDecimalPlaces(2).toFixed()}
            mode="balance"
            glow="grape"
            danger={inDebt}
            badge={inDebt ? t('wallet.debt') : undefined}
            testId="balance"
          />
          <span className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-ink-950 bg-candy-mint text-sm font-black leading-none text-ink-950 transition-transform group-hover:scale-110 md:h-6 md:w-6">
            +
          </span>
        </button>
        {D(locked).gt(0) && <span className="chip hidden font-mono md:inline-flex">🔒 {D(locked).toFixed(2)}</span>}
        {user && (
          <div className="hidden items-center gap-2 rounded-full bg-ink-850 py-1 pl-1 pr-3 xl:flex">
            <Avatar userId={user.id} avatarHash={user.avatarHash} name={user.globalName ?? user.username} size={32} className="h-8 w-8 ring-2 ring-candy-grape/60" />
            <div className="leading-tight">
              <div className="max-w-[110px] truncate text-sm font-bold">{user.globalName ?? user.username}</div>
              <div className="text-[10px] font-semibold text-candy-grape">{t('wallet.generation', { n: generation })}</div>
            </div>
          </div>
        )}
        <button
          onClick={onSettings}
          className="arcade-btn hidden border-ink-950/60 bg-ink-800 px-2.5 py-1 text-base hover:bg-ink-700 md:inline-flex"
          aria-label={t('settings.title')}
          data-testid="open-settings"
        >
          ⚙️
        </button>
        {/* 手机端：汉堡菜单 */}
        <button
          onClick={() => setMenuOpen((v) => !v)}
          className="arcade-btn flex h-9 w-9 shrink-0 items-center justify-center border-ink-950/60 bg-ink-800 text-lg md:hidden"
          aria-label={t('nav.menu')}
          aria-expanded={menuOpen}
          data-testid="open-menu"
        >
          {menuOpen ? '✕' : '☰'}
        </button>
      </div>

      <AnimatePresence>
        {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: -8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.97 }}
              className="absolute right-2 top-full z-[100] mt-2 w-60 overflow-hidden rounded-2xl border border-ink-700 bg-ink-900 shadow-[0_6px_0_0_rgba(10,6,22,0.7)] md:hidden"
              data-testid="mobile-menu"
            >
              {user && (
                <div className="flex items-center gap-2.5 border-b border-ink-800 px-3 py-3">
                  <Avatar userId={user.id} avatarHash={user.avatarHash} name={user.globalName ?? user.username} size={36} className="h-9 w-9 ring-2 ring-candy-grape/60" />
                  <div className="min-w-0 leading-tight">
                    <div className="truncate text-sm font-bold">{user.globalName ?? user.username}</div>
                    <div className="text-[11px] font-semibold text-candy-grape">{t('wallet.generation', { n: generation })}</div>
                  </div>
                </div>
              )}
              {D(locked).gt(0) && (
                <div className="border-b border-ink-800 px-3 py-2 font-mono text-xs text-ink-400">
                  🔒 {t('wallet.locked')} {D(locked).toFixed(2)}
                </div>
              )}
              {[
                ['🏆', t('nav.leaderboard'), () => open('leaderboard')],
                ['📜', t('nav.history'), () => open('history')],
                ['📊', t('nav.markets'), () => open('markets')],
                ...(questsVisible
                  ? [['🎄', questBoard ? `${t('quests.nav')} · ${questBoard.completed}/${questBoard.total}` : t('quests.nav'), () => open('quests')]]
                  : []),
                ['⚙️', t('settings.title'), onSettings],
                ...(user?.panel ? [['🛠', t('nav.admin'), () => open('panel')]] : []),
              ].map(([icon, label, action]) => (
                <button
                  key={label as string}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-bold hover:bg-ink-800"
                  onClick={() => {
                    setMenuOpen(false);
                    (action as () => void)();
                  }}
                >
                  <span className="text-lg">{icon as string}</span>
                  {label as string}
                </button>
              ))}
            </motion.div>
        )}
      </AnimatePresence>

      <LeaderboardModal open={modal === 'leaderboard'} onClose={() => setModal(null)} />
      <ResumeHistoryModal open={modal === 'history'} onClose={() => setModal(null)} />
      <MarketPickerModal open={modal === 'markets'} onClose={() => setModal(null)} />
      {questsVisible && <QuestsModal open={modal === 'quests'} onClose={() => setModal(null)} />}
      {modal === 'shop' && (
        <Suspense fallback={null}>
          <ExchangeShop open onClose={() => setModal(null)} />
        </Suspense>
      )}
      {user?.panel && modal === 'panel' && (
        <Suspense fallback={null}>
          <AdminPanel open onClose={() => setModal(null)} />
        </Suspense>
      )}
    </header>
  );
}
