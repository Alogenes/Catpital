/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // 「猫咪街机」夜空紫：替代原先压抑的纯黑。数字越小越亮。
        // 色值在 index.css 的 CSS 变量里（:root 默认紫色，[data-theme='xmas'] 换成圣诞松林配色）
        ink: Object.fromEntries(
          [950, 900, 850, 800, 700, 600, 500, 400, 300, 200, 100].map((k) => [k, `rgb(var(--ink-${k}) / <alpha-value>)`]),
        ),
        // 涨跌色由 CSS 变量决定（红涨绿跌 / 绿涨红跌 可切换）
        up: 'rgb(var(--c-up) / <alpha-value>)',
        down: 'rgb(var(--c-down) / <alpha-value>)',
        // 糖果色强调
        candy: {
          pink: '#ff6fae',
          mint: '#3ddc97',
          sun: '#ffd166',
          sky: '#6ec8ff',
          // 主强调色（选中态、主按钮）：跟随主题
          grape: 'rgb(var(--grape) / <alpha-value>)',
          peach: '#ff9f6e',
        },
        gold: '#ffd166',
        blood: '#ff3b5c',
        accent: 'rgb(var(--grape) / <alpha-value>)',
      },
      fontFamily: {
        // 圆体优先，贴合休闲风；不加载任何外部字体（Discord CSP）
        sans: ['ui-rounded', '"SF Pro Rounded"', '"Hiragino Maru Gothic ProN"', '"PingFang SC"', '"Microsoft YaHei UI"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"SF Mono"', 'Consolas', 'monospace'],
      },
      keyframes: {
        shake: {
          '0%,100%': { transform: 'translate(0,0)' },
          '10%,50%,90%': { transform: 'translate(-8px,4px)' },
          '30%,70%': { transform: 'translate(8px,-4px)' },
        },
        wiggle: {
          '0%,100%': { transform: 'rotate(0deg) translateX(0)' },
          '25%': { transform: 'rotate(-3deg) translateX(-1px)' },
          '75%': { transform: 'rotate(3deg) translateX(1px)' },
        },
        marquee: { from: { transform: 'translateX(0)' }, to: { transform: 'translateX(-50%)' } },
        jolt: {
          '0%,100%': { transform: 'translateX(0)' },
          '20%,60%': { transform: 'translateX(-4px) rotate(-1deg)' },
          '40%,80%': { transform: 'translateX(4px) rotate(1deg)' },
        },
        blink: { '0%,100%': { opacity: '1' }, '50%': { opacity: '0.35' } },
        flashUp: { '0%': { backgroundColor: 'rgb(var(--c-up) / 0.35)' }, '100%': { backgroundColor: 'transparent' } },
        flashDown: { '0%': { backgroundColor: 'rgb(var(--c-down) / 0.35)' }, '100%': { backgroundColor: 'transparent' } },
        bob: { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-2px)' } },
        // 礼包：点了打不开时左右摇晃
        giftShake: {
          '0%,100%': { transform: 'rotate(0deg)' },
          '15%': { transform: 'rotate(-9deg) translateY(-4px)' },
          '30%': { transform: 'rotate(8deg) translateY(-6px)' },
          '45%': { transform: 'rotate(-6deg) translateY(-3px)' },
          '60%': { transform: 'rotate(4deg)' },
          '75%': { transform: 'rotate(-2deg)' },
        },
        giftFloat: { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-6px)' } },
      },
      animation: {
        shake: 'shake 0.5s ease-in-out 2',
        wiggle: 'wiggle 0.35s ease-in-out infinite',
        marquee: 'marquee var(--marquee-duration, 40s) linear infinite',
        jolt: 'jolt 0.45s ease-in-out',
        blink: 'blink 1.2s ease-in-out infinite',
        flashUp: 'flashUp 0.6s ease-out',
        flashDown: 'flashDown 0.6s ease-out',
        bob: 'bob 2.4s ease-in-out infinite',
        giftShake: 'giftShake 0.6s ease-in-out',
        giftFloat: 'giftFloat 3.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
