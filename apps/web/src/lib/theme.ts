/** 皮肤：auto = 节日期间自动换圣诞皮肤；xmas / classic = 固定 */
export type ThemeMode = 'auto' | 'xmas' | 'classic';
export type ResolvedTheme = 'xmas' | 'classic';

/** 自动模式下的圣诞季：12 月 1 日 – 1 月 6 日（三王节）按玩家本地日期 */
export function isXmasSeason(now = new Date()): boolean {
  const m = now.getMonth();
  const d = now.getDate();
  return m === 11 || (m === 0 && d <= 6);
}

export function resolveTheme(mode: ThemeMode | undefined, now = new Date()): ResolvedTheme {
  if (mode === 'xmas' || mode === 'classic') return mode;
  return isXmasSeason(now) ? 'xmas' : 'classic';
}

/** 写到 <html data-theme>，CSS 变量据此切换色板 */
export function applyTheme(mode: ThemeMode | undefined) {
  const theme = resolveTheme(mode);
  document.documentElement.dataset.theme = theme;
  return theme;
}
