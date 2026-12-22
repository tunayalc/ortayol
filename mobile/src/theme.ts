// Electric cobalt and obsidian ink on crisp white or deep slate-dark surfaces. Text pairs meet WCAG AA (4.5:1), borders 3:1.
export const light = {
  background: '#FFFFFF', surface: '#FFFFFF', text: '#0F172A', secondary: '#475569',
  border: '#7C8A9E', primary: '#0052E0', onPrimary: '#FFFFFF', tint: '#EEF4FF',
  accent: '#0044BD', accentTint: '#F4F7FB', warning: '#854D0E', warningTint: '#FEF3C7',
  error: '#B91C1C', errorTint: '#FEE2E2', divider: '#E2E8F0', overlay: '#0F172A80',
};
export const dark: typeof light = {
  background: '#0B0E14', surface: '#131822', text: '#F8FAFC', secondary: '#CBD5E1',
  border: '#7D8BA1', primary: '#5B9BFF', onPrimary: '#06122B', tint: '#18243A',
  accent: '#8AB8FF', accentTint: '#1A2233', warning: '#FCD34D', warningTint: '#3B2D14',
  error: '#FCA5A5', errorTint: '#3B1D22', divider: '#242E42', overlay: '#00000099',
};
export type Theme = typeof light;

export const appearances = ['Sistem', 'Açık', 'Koyu'] as const;
const KEY = 'ortayol-appearance';
type LookStorage = { get: (key: string) => Promise<string | null>; set: (key: string, value: string) => Promise<void> };
export async function savedAppearance(storage: LookStorage): Promise<string> {
  try { const look = await storage.get(KEY); return appearances.find(choice => choice === look) || 'Sistem'; } catch { return 'Sistem'; }
}
export async function saveAppearance(storage: LookStorage, look: string): Promise<void> {
  try { await storage.set(KEY, look); } catch { /* the phone's own setting next time */ }
}
