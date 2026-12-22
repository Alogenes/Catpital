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

/** 帽子宽度（em）与帽檐下沿离字顶的距离（em） */
const HAT_W = 0.95;
const HAT_BRIM = 0.4;

/**
 * 戴在 emoji 头上的圣诞帽（内联 SVG，不请求外部资源）。父元素要 `relative` + `leading-none`（盒子正好 1em 高）。
 * 位置全用 em，跟着字号缩放：
 *   - emoji 字形在自己的字宽里水平居中（Windows 的猫字宽约 1.37em），所以帽檐中心对准父元素的 50%，而不是左上角；
 *   - 帽檐下沿落在字顶往下 0.4em，正好压在额头上、两只耳朵从帽檐两边露出来；
 *   - 绕帽檐中心微微歪一点，帽尖和绒球垂向右边。
 * 帽檐中心在 viewBox 里是 x≈22/48、下沿 y≈32.7/36，换算成宽度的比例是 0.458 和 0.68。
 */
export function SantaHat({ className = '' }: { className?: string }) {
  const theme = useResolvedTheme();
  if (theme !== 'xmas') return null;
  return (
    <svg
      viewBox="0 0 48 36"
      className={`pointer-events-none absolute overflow-visible ${className}`}
      style={{
        width: `${HAT_W}em`,
        height: `${HAT_W * 0.75}em`,
        left: `calc(50% - ${(0.458 * HAT_W).toFixed(3)}em)`,
        top: `${(HAT_BRIM - 0.68 * HAT_W).toFixed(3)}em`,
        transformOrigin: '46% 90%',
        transform: 'rotate(-8deg)',
      }}
      aria-hidden
      data-testid="santa-hat"
    >
      {/* 帽身：从帽檐左端弯上去，帽尖往右垂下 */}
      <path d="M7 27 C 8 15, 16 5, 28 5 C 35 5, 40 9, 42.5 17 C 38.5 14.5, 34.5 15, 33.5 19 L 37 27 Z" fill="#d63a55" />
      {/* 背光一侧的暗面 + 左上的一道高光，让帽子有点立体感 */}
      <path d="M28 5 C 35 5, 40 9, 42.5 17 C 38.5 14.5, 34.5 15, 33.5 19 L 37 27 L 31 27 C 30 18, 31 10, 28 5 Z" fill="#b02a45" />
      <path d="M12 22 C 14 14, 19 9, 25 8" stroke="#ff7a8e" strokeWidth="2" strokeLinecap="round" fill="none" opacity=".55" />
      {/* 绒球 */}
      <circle cx="42.5" cy="18.5" r="4.6" fill="#fffdf6" />
      <circle cx="43.6" cy="19.8" r="2.4" fill="#e8e0d2" opacity=".7" />
      {/* 帽檐：顺着头顶弯一点，下沿加一道阴影 */}
      <path d="M5.5 29 Q 22 23.5 38.5 29" stroke="#fffdf6" strokeWidth="7.5" strokeLinecap="round" fill="none" />
      <path d="M7 31.2 Q 22 26.5 37 31.2" stroke="#e8e0d2" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity=".8" />
    </svg>
  );
}
