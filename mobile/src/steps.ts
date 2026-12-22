import { categories, categoryNames } from './catalog';
import { participantProblem, profileOf } from './domain';
import { neverMatches } from './conditions';
import { upcomingWindow } from './timeWindow';
import type { Preferences, SearchInput } from './types';
import type { Progress } from './search';

// The four pages of a search, without React, so that the rules can be tested on their own.
export type Step = 'place' | 'people' | 'priorities' | 'results';
export const steps: ReadonlyArray<{ id: Step; label: string }> = [
  { id: 'place', label: 'Yer ve saat' }, { id: 'people', label: 'Kişiler' }, { id: 'priorities', label: 'Öncelikler' }, { id: 'results', label: 'Öneriler' },
];

/** The steps opened so far, the one on screen last. Each stands once, so going back always ends after three times. */
export const visit = (history: Step[], next: Step): Step[] => [...history.filter(step => step !== next), next];

/** `room`: how many members have added their place, null while the host types people in. */
export type StepState = { input: SearchInput; preferences: Preferences; max: number; room: number | null; results: number | null; outdated: boolean };
const chosenTypes = (input: SearchInput) => input.categories?.length ? input.categories : [input.category];

export function stepReady(step: Step, s: StepState): boolean {
  if (step === 'place') return Boolean(s.input.city.trim());
  if (step === 'people') return s.room === null ? !participantProblem(s.input.participants, s.max) : s.room >= 2;
  if (step === 'priorities') return !neverMatches(s.preferences.conditions);
  return Boolean(s.results) && !s.outdated;
}

/** What a step holds, in a few words: shown where there is room and read out everywhere. */
export function stepValue(step: Step, s: StepState): string {
  if (step === 'place') {
    const [first, ...more] = chosenTypes(s.input);
    return [s.input.city.trim(), `${categoryNames[first!] || first}${more.length ? ` +${more.length}` : ''}`].filter(Boolean).join(' · ');
  }
  if (step === 'people') return `${s.room ?? s.input.participants.length} kişi`;
  if (step === 'priorities') return profileOf(s.preferences.weights) || 'Özel';
  return s.results === null ? '' : `${s.results} öneri`;
}

export type Problem = { step: Step; field: string; message: string };
/** The first field that keeps the search from starting. A room's members are checked by the server's list instead. */
export function firstProblem(input: SearchInput, max: number, room: boolean, now: number): Problem | null {
  if (!input.city.trim()) return { step: 'place', field: 'city', message: 'Şehir adını girin.' };
  try { if (input.timeWindow) upcomingWindow(input.timeWindow, now); }
  catch (cause) { return { step: 'place', field: 'time', message: (cause as Error).message }; }
  const person = room ? null : participantProblem(input.participants, max);
  return person && { step: 'people', field: person.field ? `${person.field}-${person.index}` : 'people', message: person.message };
}

/** The one main button at the bottom. `changed`: the room is no longer the group that was searched for. */
export type MainAction = 'next' | 'connect' | 'search' | 'again' | 'show' | null;
export function mainAction(step: Step, s: { connected: boolean; results: boolean; outdated: boolean; changed: boolean }): MainAction {
  if (s.results && !s.outdated && !s.changed) return step === 'results' ? null : 'show';
  if (step === 'place' && !s.results && !s.changed) return 'next';
  if (!s.connected) return 'connect';
  return s.changed ? 'again' : 'search';
}

export const stages = ['Hazırlık', 'Mekânlar', 'Yol süreleri', 'Sıralama'];
export const stageIndex: Record<Progress, number> = { parse: 0, scenario: 0, candidates: 1, routes: 2, recommend: 3 };

const COMMON = ['cafe', 'restaurant', 'park', 'cinema', 'shopping_mall', 'museum'];
const GAP = 8, LETTER = 7.6, CHIP = 30, CHECK = 20, ALL = 132;  // widths at the normal text size
/** The venue types that fit on two lines beside "Tüm türler": the chosen ones first, then common ones. `rest` counts the chosen ones left out. */
export function venueChips(selected: string[], width: number, scale = 1): { shown: string[]; rest: number } {
  const wide = (id: string) => Math.min(width, (categoryNames[id] || id).length * LETTER * scale + CHIP + (selected.includes(id) ? CHECK : 0));
  const fits = (ids: string[]) => {
    let line = 1, used = 0;
    for (const size of [...ids.map(wide), Math.min(width, ALL * scale)]) {
      if (used && used + GAP + size > width) { line++; used = size; } else used += (used ? GAP : 0) + size;
    }
    return line <= 2;
  };
  const shown = selected.slice(0, 1);
  for (const id of [...selected.slice(1), ...COMMON.filter(id => !selected.includes(id))]) if (fits([...shown, id])) shown.push(id);
  return { shown, rest: selected.filter(id => !shown.includes(id)).length };
}

/** "cay" finds "Çay evi": people type without Turkish letters too. */
const plain = (text: string) => text.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Everyday words that are not in the names of the catalog. */
export const everyday: Record<string, string> = {
  cafe: 'kahve', restaurant: 'yemek lokanta', breakfast: 'brunch', dessert: 'dondurma pasta', fast_food: 'yemek burger pizza', bar: 'bira',
  go_kart: 'karting', sports: 'halı saha futbol basketbol', fitness: 'gym', arcade: 'atari', cinema: 'film', night_club: 'disko', amusement_park: 'lunapark',
  museum: 'sergi', art_gallery: 'sergi', library: 'ders', spa: 'masaj', shopping_mall: 'avm',
};
export const findVenues = (query: string) => categories.filter(item => plain(`${item.label} ${item.group} ${everyday[item.id] || ''}`).includes(plain(query.trim())));
