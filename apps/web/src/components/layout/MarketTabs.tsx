import { D } from '@catpital/shared';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { decimalsOf, fmt, fmtPct } from '../../lib/format';
import { sound } from '../../lib/sound';
import { useMarkets } from '../../stores/markets';
import { useSession } from '../../stores/session';
import { useSettings } from '../../stores/settings';
import { visibleMarkets } from '../../lib/marketPicks';

/** 市场吉祥物（未知代码按类型兜底） */
const MASCOT: Record<string, string> = {
  MEOW: '🐱',
  WOOF: '🐶',
  FIH: '🐟',
  BTC: '🪙',
  EURUSD: '💶',
  // 美股
  NVDA: '🎮',
  AMD: '🖥️',
  INTC: '💻',
  // 西班牙
  SAN: '🏦',
  BBVA: '💳',
  ITX: '👗',
  IBE: '⚡',
  TEF: '📞',
};
export const mascotOf = (code: string, kind?: string) => MASCOT[code] ?? (kind === 'CRYPTO' ? '💎' : kind === 'FOREX' ? '💱' : '📈');
/** 交易所所在地（按交易时段的时区判断；程序随机 / 加密货币 / 外汇市场返回空）。
 *  用文字 US / ES 而不是国旗 emoji：Windows（含 Discord 桌面端）不显示国旗 emoji，只会显示两个字母 */
const REGION_BY_TZ: Record<string, string> = { 'America/New_York': 'US', 'Europe/Madrid': 'ES' };
export const regionOf = (m: { kind?: string; tradingHours?: { timezone?: string } | null }) =>
  m.kind === 'STOCK' ? (REGION_BY_TZ[m.tradingHours?.timezone ?? ''] ?? '') : '';

/** 地区小标签（US / ES） */
export function RegionBadge({ market, className = '' }: { market: { kind?: string; tradingHours?: { timezone?: string } | null }; className?: string }) {
  const r = regionOf(market);
  if (!r) return null;
  return <span className={`rounded bg-ink-700/80 px-1 font-mono text-[9px] font-black leading-[14px] tracking-wider text-ink-200 ${className}`}>{r}</span>;
}

/** 展示用代码：外汇对加斜杠（EURUSD → EUR/USD）；接口、URL 里仍用不带斜杠的代码 */
export const codeLabel = (code: string, kind?: string) => (kind === 'FOREX' && code.length === 6 ? `${code.slice(0, 3)}/${code.slice(3)}` : code);

/** 市场切换卡片：吉祥物、最新价、涨跌幅、是否持仓 */
export function MarketTabs() {
  const { i18n } = useTranslation();
  const list = useMarkets((s) => s.list);
  const selected = useMarkets((s) => s.selected);
  const prices = useMarkets((s) => s.prices);
  const select = useMarkets((s) => s.select);
  const positions = useSession((s) => s.positions);
  // 只显示玩家在「📊 市场」里选的（最多 5 个，按玩家排的顺序）
  const picked = useSettings((s) => s.markets);
  const pinned = visibleMarkets(list, picked);
  // 当前看的市场不在行情栏里（比如从圣诞任务页跳过去、行情栏又已经满了）：临时补一个虚线卡片，切走后自动消失
  const extra = selected && !pinned.some((m) => m.code === selected) ? list.find((m) => m.code === selected) : undefined;
  const shown = extra ? [...pinned, extra] : pinned;
  const pillsRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLElement>(null);
  // 切换市场后把选中的卡片滚进可视区域（行情栏放不下时，临时卡片在最右边）
  useEffect(() => {
    for (const nav of [pillsRef.current, tabsRef.current]) {
      const el = nav?.querySelector<HTMLElement>('[data-active]');
      if (!nav || !el || nav.offsetParent === null) continue;
      const left = el.offsetLeft; // nav 是 relative，offsetLeft 就是相对 nav 内容区的位置
      if (left < nav.scrollLeft || left + el.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollTo({ left: Math.max(0, left - 8), behavior: 'smooth' });
    }
  }, [selected, extra]);

  return (
    <>
    {/* 手机端：横向滑动的小胶囊 */}
    <nav ref={pillsRef} className="hide-scrollbar relative flex w-full min-w-0 shrink-0 flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain px-0.5 py-0.5 [touch-action:pan-x] md:hidden" data-testid="market-pills">
      {shown.map((m) => {
        const price = prices[m.code]?.price ?? m.price;
        const change = D(price).minus(m.initialPrice).div(m.initialPrice);
        const active = m.code === selected;
        const closed = !m.open || m.status !== 'ACTIVE';
        return (
          <button
            key={m.code}
            data-active={active ? '' : undefined}
            onClick={() => {
              sound.play('click');
              select(m.code);
            }}
            className={`flex shrink-0 items-center gap-1 rounded-full border-2 px-2.5 py-1 text-xs font-extrabold ${
              active ? 'border-candy-grape bg-candy-grape/20 text-ink-100' : 'border-ink-700/70 bg-ink-900/85 text-ink-300'
            } ${closed ? 'opacity-60' : ''} ${m === extra ? 'border-dashed' : ''}`}
          >
            <span>{mascotOf(m.code, m.kind)}</span>
            {codeLabel(m.code, m.kind)}
            {positions[m.code] && <span className={`h-1.5 w-1.5 rounded-full ${positions[m.code]!.side === 'LONG' ? 'bg-up' : 'bg-down'}`} />}
            <span className={`font-mono text-[10px] ${change.gte(0) ? 'text-up' : 'text-down'}`}>{fmtPct(change, 1)}</span>
          </button>
        );
      })}
    </nav>
    <nav ref={tabsRef} className="hide-scrollbar relative hidden min-w-0 max-w-full shrink flex-nowrap gap-2 overflow-x-auto overscroll-x-contain px-0.5 pb-1.5 pt-1 md:flex" data-testid="market-tabs">
      {shown.map((m) => {
        const price = prices[m.code]?.price ?? m.price;
        const change = D(price).minus(m.initialPrice).div(m.initialPrice);
        const active = m.code === selected;
        const pos = positions[m.code];
        const closed = !m.open || m.status !== 'ACTIVE';
        return (
          <button
            key={m.code}
            data-active={active ? '' : undefined}
            onClick={() => {
              sound.play('click');
              select(m.code);
            }}
            className={`relative flex w-[136px] shrink-0 items-center gap-2 overflow-hidden rounded-2xl border-2 px-2.5 py-1.5 text-left transition-all ${
              active
                ? '-translate-y-0.5 border-candy-grape bg-candy-grape/15 shadow-[0_5px_0_0_rgb(var(--grape-deep))]'
                : 'border-ink-700/70 bg-ink-900/85 shadow-[0_4px_0_0_rgba(10,6,22,0.6)] hover:border-ink-500'
            } ${closed ? 'opacity-60' : ''} ${m === extra ? 'border-dashed' : ''}`}
            data-temp={m === extra ? '' : undefined}
          >
            <span className={`text-2xl ${active ? 'animate-bob' : ''}`}>{mascotOf(m.code, m.kind)}</span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1 text-sm font-extrabold">
                {codeLabel(m.code, m.kind)}
                {pos && <span className={`h-2 w-2 rounded-full ${pos.side === 'LONG' ? 'bg-up' : 'bg-down'}`} title={pos.side} />}
                {closed && <span className="text-[10px]">💤</span>}
              </span>
              <span className="block truncate text-[10px] text-ink-400 [@media(max-height:760px)]:hidden">{m.nameI18n[i18n.language] ?? m.name}</span>
              <span className="flex items-baseline justify-between gap-1 font-mono text-[11px] tabular-nums">
                <span>{fmt(price, Math.min(decimalsOf(m.tickSize), 4))}</span>
                <span className={change.gte(0) ? 'text-up' : 'text-down'}>{fmtPct(change, 1)}</span>
              </span>
            </span>
          </button>
        );
      })}
    </nav>
    </>
  );
}
