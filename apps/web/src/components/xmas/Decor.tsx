import { type CSSProperties, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useResolvedTheme, useSettings } from '../../stores/settings';

/** 简单可复现的伪随机（雪花位置每次渲染一致，不会闪） */
function seeded(n: number) {
  let s = n * 9301 + 49297;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

/**
 * 🎄 下雪：圣诞皮肤 + 特效开关打开时才显示；固定在所有卡片后面，不挡点击；
 * 系统"减少动态效果"时由 CSS 隐藏。纯 CSS 动画，不占 JS 帧。
 */
export function Snowfall({ count = 46 }: { count?: number }) {
  const theme = useResolvedTheme();
  const vfx = useSettings((s) => s.vfx);
  const flakes = useMemo(() => {
    const rnd = seeded(7);
    return Array.from({ length: count }, (_, i) => {
      const size = 2 + rnd() * 4;
      return {
        key: i,
        style: {
          left: `${rnd() * 100}%`,
          width: `${size}px`,
          height: `${size}px`,
          '--o': (0.35 + rnd() * 0.5).toFixed(2),
          '--b': size > 4.5 ? '1px' : '0px',
          '--d': `${(9 + rnd() * 12).toFixed(1)}s`,
          '--delay': `${(-rnd() * 20).toFixed(1)}s`,
          '--sway': `${Math.round(-30 + rnd() * 60)}px`,
        } as CSSProperties,
      };
    });
  }, [count]);
  if (theme !== 'xmas' || !vfx) return null;
  return createPortal(
    <div className="snowfall" aria-hidden data-testid="snowfall">
      {flakes.map((f) => (
        <span key={f.key} className="snowflake" style={f.style} />
      ))}
    </div>,
    document.body,
  );
}

const BULB_COLORS = ['#ff4d6d', '#ffd166', '#3ddc97', '#6ec8ff', '#ff9f6e'];

/** 顶栏上沿的一串彩灯（只在圣诞皮肤下出现） */
export function XmasLights({ count = 22 }: { count?: number }) {
  const theme = useResolvedTheme();
  if (theme !== 'xmas') return null;
  return (
    <div className="xmas-lights" aria-hidden data-testid="xmas-lights">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="xmas-bulb"
          style={{ '--bulb': BULB_COLORS[i % BULB_COLORS.length], '--tw': `${((i * 0.37) % 1.6).toFixed(2)}s` } as CSSProperties}
        />
      ))}
    </div>
  );
}

/** 戴在 Logo 小猫头上的圣诞帽（内联 SVG，不请求外部资源） */
export function SantaHat({ className = '' }: { className?: string }) {
  const theme = useResolvedTheme();
  if (theme !== 'xmas') return null;
  return (
    <svg viewBox="0 0 40 32" className={`pointer-events-none absolute ${className}`} aria-hidden data-testid="santa-hat">
      <path d="M6 24 C 10 8, 24 2, 33 9 C 29 11, 27 15, 27 22 Z" fill="#d63a55" />
      <path d="M33 9 C 36 12, 37 16, 36 19" stroke="#d63a55" strokeWidth="4" strokeLinecap="round" fill="none" />
      <circle cx="36" cy="21" r="3.6" fill="#fffdf6" />
      <rect x="3" y="21.5" width="27" height="7" rx="3.5" fill="#fffdf6" />
    </svg>
  );
}
