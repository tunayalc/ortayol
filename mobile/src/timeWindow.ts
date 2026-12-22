import type { TimeWindow } from './types';

// The server's rules: at most 17 steps, up to 60 days ahead, no meeting time that starts within 15 minutes.
export const MAX_STEPS = 17, MAX_DAYS_AHEAD = 60, LEAD_MINUTES = 15;
export const stepChoices = [[30, '30 dakikada bir'], [60, 'Saatte bir'], [120, '2 saatte bir']] as const;
const DAY_START = 6 * 60, DAY_END = 23 * 60, GRID = 30, DAY_MS = 86_400_000;
const days = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const shortDays = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const months = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

export const toMinutes = (text: string) => { const [h, m] = text.split(':').map(Number); return h! * 60 + m!; };
export const toClock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// Turkey is UTC+3 all year. A date is kept as text and counted in whole UTC days, so neither the phone's zone nor daylight saving moves it.
const inTurkey = (now: number) => new Date(now + 3 * 3_600_000);
export const today = (now: number) => inTurkey(now).toISOString().slice(0, 10);
const clockNow = (now: number) => { const t = inTurkey(now); return t.getUTCHours() * 60 + t.getUTCMinutes(); };
export const addDays = (date: string, count: number) => new Date(Date.parse(date) + count * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const weekday = (date: string) => new Date(Date.parse(date)).getUTCDay();
/** "Cumartesi 26 Aralık", as the server writes it. */
export const dayTitle = (date: string) => `${days[weekday(date)]} ${Number(date.slice(8))} ${months[Number(date.slice(5, 7)) - 1]}`;
export const dayLabel = (date: string, now: number) => {
  const away = daysBetween(today(now), date);
  return away === 0 ? 'Bugün' : away === 1 ? 'Yarın' : `${days[weekday(date)]} ${Number(date.slice(8))}`;
};
/** "Cmt" and "26" for one cell of the week. */
export const dayNames = (date: string, now: number): [string, string] => {
  const away = daysBetween(today(now), date);
  return [away === 0 ? 'Bugün' : away === 1 ? 'Yarın' : shortDays[weekday(date)]!, String(Number(date.slice(8)))];
};
export const windowTitle = (w: TimeWindow) => `${dayTitle(w.date)}, ${w.start}–${w.end}`;

/** First start that can still be offered on that day, on the half hour. */
const earliest = (date: string, now: number) => date > today(now) ? 0 : Math.ceil((clockNow(now) + LEAD_MINUTES) / GRID) * GRID;
const lastDay = (now: number) => addDays(today(now), MAX_DAYS_AHEAD);
const firstDay = (now: number) => earliest(today(now), now) + GRID <= DAY_END ? today(now) : addDays(today(now), 1);

/** The selectable days of one week, counted from today. Today is left out when no hour is left. */
export function weekDays(page: number, now: number): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(today(now), page * 7 + i)).filter(d => d >= firstDay(now) && d <= lastDay(now));
}
export const weekOf = (date: string, now: number) => Math.max(0, Math.min(Math.floor(MAX_DAYS_AHEAD / 7), Math.floor(daysBetween(today(now), date) / 7)));

/** How far each end of the window can move: end after start, at most 17 steps, nothing that has passed. */
export function windowLimits(w: TimeWindow, now: number) {
  const start = toMinutes(w.start), end = toMinutes(w.end), reach = MAX_STEPS * w.step_minutes;
  return { startMin: Math.max(DAY_START, earliest(w.date, now), end - reach), startMax: end - GRID,
    endMin: start + GRID, endMax: Math.min(DAY_END, start + reach), full: end - start + GRID > reach };
}

/** The nearest window that can be chosen: used by the picker after every change. */
export function fitWindow(w: TimeWindow, now: number): TimeWindow {
  const date = !(w.date >= firstDay(now)) ? firstDay(now) : w.date > lastDay(now) ? lastDay(now) : w.date;
  const wanted = toMinutes(w.start), length = Math.max(GRID, toMinutes(w.end) - wanted);
  const start = Math.max(wanted, earliest(date, now));
  // A window that has passed keeps its length as far as the day allows.
  const end = toMinutes(w.end) > start ? toMinutes(w.end) : Math.max(start + GRID, Math.min(DAY_END, start + length));
  return { ...w, date, start: toClock(start), end: toClock(Math.min(end, start + MAX_STEPS * w.step_minutes)) };
}

/** Next Saturday afternoon; on a Saturday that is a week later. */
export function defaultWindow(now: number): TimeWindow {
  return { date: addDays(today(now), (6 - weekday(today(now)) + 7) % 7 || 7), start: '14:00', end: '19:00', step_minutes: 30 };
}

/** Checks a window right before it is sent and drops the hours that have passed since it was chosen. */
export function upcomingWindow(w: TimeWindow, now: number): TimeWindow {
  const start = toMinutes(w.start), end = toMinutes(w.end);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.date) || !Number.isFinite(Date.parse(w.date)) || !Number.isFinite(start) || !Number.isFinite(end)) throw new Error('Buluşma gününü ve saatini yeniden seçin.');
  if (end <= start) throw new Error('Bitiş saati başlangıçtan sonra olmalı.');
  if ((end - start) / w.step_minutes > MAX_STEPS) throw new Error('Saat aralığı çok geniş. Aralığı daraltın veya saatleri daha seyrek deneyin.');
  if (w.date < today(now)) throw new Error('Seçtiğiniz gün geçti. Buluşma gününü yeniden seçin.');
  if (w.date > lastDay(now)) throw new Error(`En fazla ${MAX_DAYS_AHEAD} gün sonrası seçilebilir.`);
  if (w.date > today(now)) return w;
  let first = start;
  while (first < clockNow(now) + LEAD_MINUTES) first += w.step_minutes;
  if (first > end) throw new Error('Bu saat aralığı bugün için geçti. Daha geç bir saat veya başka bir gün seçin.');
  // When only the last hour is left the server narrows the window itself.
  return first === start || first === end ? w : { ...w, start: toClock(first) };
}
