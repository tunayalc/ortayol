import type { Candidate, CriterionWeights, Mobility, Participant, Preferences, Recommendation, RouteMetric, SearchInput, Suggestion } from './types';
import { neverMatches, validateConditions } from './conditions';
import { MAX_STEPS, toMinutes, windowTitle } from './timeWindow';

export { categories, MAX_CATEGORIES, categoryIds } from './catalog';
export const travelModes = [
  { id: 'driving', label: 'Araç' }, { id: 'transit', label: 'Toplu taşıma' }, { id: 'walking', label: 'Yürüme' }, { id: 'bicycling', label: 'Bisiklet' },
] as const;

// Moving one criterion moves the other two so the weights keep summing to 100.
export function rebalanceWeights(weights: CriterionWeights, key: keyof CriterionWeights, value: number): CriterionWeights {
  const keys = Object.keys(weights) as Array<keyof CriterionWeights>;
  const next = Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)));
  const others = keys.filter(k => k !== key);
  const rest = 100 - next;
  const total = others.reduce((sum, k) => sum + (weights[k] || 0), 0);
  const result = { ...weights, [key]: next } as CriterionWeights;
  let used = 0;
  others.forEach((k, i) => {
    if (i === others.length - 1) { result[k] = rest - used; return; }
    const share = total > 0 ? Math.round(rest * (weights[k] || 0) / total) : Math.round(rest / others.length);
    result[k] = Math.min(rest - used, share);
    used += result[k];
  });
  return result;
}
export const profiles = [
  { label: 'Dengeli', hint: 'Üçü de eşit etkili', weights: { rating: 34, cost: 33, proximity: 33 } },
  { label: 'Puan', hint: 'Mekân puanı öne çıkar', weights: { rating: 60, cost: 20, proximity: 20 } },
  { label: 'Fiyat', hint: 'Uygun fiyat öne çıkar', weights: { rating: 20, cost: 60, proximity: 20 } },
  { label: 'Yakınlık', hint: 'Herkese yakın yerler', weights: { rating: 20, cost: 20, proximity: 60 } },
];
export const profileOf = (weights: CriterionWeights) => profiles.find(p => JSON.stringify(p.weights) === JSON.stringify(weights))?.label;
export const initialMobility: Mobility = { fairness: 30, carbon: 0, avoid_crowds: false };
export const initialPreferences: Preferences = { weights: { rating: 34, cost: 33, proximity: 33 }, minRating: null, maxMinutes: null, k: 3, mobility: initialMobility };
export const mobilityLevels: Array<[number, string]> = [[0, 'Önemsiz'], [30, 'Önemli'], [50, 'Çok önemli']];
export const mobilityLevel = (value: number) => mobilityLevels[value <= 0 ? 0 : value < 50 ? 1 : 2]![1];
/** The two priorities together stay within 80, so raising one to the top lowers the other to "Önemli". */
export function setMobilityLevel(mobility: Mobility, key: 'fairness' | 'carbon', value: number): Mobility {
  const other = key === 'fairness' ? 'carbon' : 'fairness';
  return { ...mobility, [key]: value, [other]: Math.min(mobility[other], 80 - value) };
}
/** What the folded detailed settings hold, limits included: they thin out the results. */
export function settingsLine({ weights, minRating, maxMinutes }: Preferences): string {
  let shares: CriterionWeights;
  try { shares = normalizeWeights(weights); } catch { return 'En az bir kriterin ağırlığını artırın.'; }
  const percent = (n: number) => `%${Math.round(n * 100)}`;
  return [`Puan ${percent(shares.rating)}, Fiyat ${percent(shares.cost)}, Yakınlık ${percent(shares.proximity)}`,
    minRating === null ? '' : `en az ${minRating.toLocaleString('tr-TR')} puan`, maxMinutes === null ? '' : `en çok ${maxMinutes} dk`].filter(Boolean).join(' · ');
}
export const weightLabel = (weight: number) => weight === 1 ? 'Normal' : `Ağırlık ${weight.toLocaleString('tr-TR')}×`;
export const travelLabel = (id?: string | null) => travelModes.find(mode => mode.id === id)?.label;
export const makeParticipants = (count: number): Participant[] => Array.from({ length: count }, (_, i) => ({ label: `Kişi ${i + 1}`, value: '', delta_weight: 1 }));

export function normalizeWeights(weights: CriterionWeights): CriterionWeights {
  const values = [weights.rating, weights.cost, weights.proximity];
  if (values.some(n => !Number.isFinite(n) || n < 0) || values.every(n => n === 0)) {
    throw new Error('En az bir seçim kriterinin ağırlığı sıfırdan büyük olmalı.');
  }
  const sum = values.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum)) throw new Error('Kriter ağırlıklarının toplamı geçersiz.');
  return { rating: weights.rating / sum, cost: weights.cost / sum, proximity: weights.proximity / sum };
}

export type ParticipantProblem = { index: number; field: 'name' | 'place' | null; message: string };
/** The first thing that keeps these people from being searched for, and whose field it is about. */
export function participantProblem(participants: Participant[], max = 8): ParticipantProblem | null {
  if (participants.length < 2 || participants.length > max) return { index: 0, field: null, message: `2 ile ${max} arasında kişi ekleyin.` };
  for (const [index, person] of participants.entries()) {
    if (!person.label.trim() || person.label.length > 80) return { index, field: 'name', message: `${index + 1}. kişinin adını kontrol edin.` };
    if (!person.value.trim() || person.value.length > 2048) return { index, field: 'place', message: `${index + 1}. kişinin konumunu girin.` };
    if (!Number.isFinite(person.delta_weight) || person.delta_weight < 0.5 || person.delta_weight > 2) return { index, field: null, message: 'Kişi yakınlık ağırlığı 0,5 ile 2 arasında olmalı.' };
  }
  return null;
}
export function validateParticipants(participants: Participant[], max = 8): void {
  const problem = participantProblem(participants, max);
  if (problem) throw new Error(problem.message);
}

export function inputKey(input: SearchInput): string {
  // Preference changes and another day or hour reuse the same places and routes; location/name changes and turning the time window on or off do not.
  return JSON.stringify([input.city.trim(), input.categories?.length ? input.categories : [input.category], input.travelMode || 'driving', input.participants.map(p => [p.label.trim(), p.value.trim(), p.travel_mode || '']), Boolean(input.accessible), Boolean(input.timeWindow)]);
}

export function participantWeights(participants: Participant[]): Record<string, number> {
  return Object.fromEntries(participants.map((p, i) => [`user-${i + 1}`, p.delta_weight]));
}

export function validateSuggestion(value: Suggestion, participants: Participant[]): Suggestion {
  validateConditions(value.conditions);
  const weights = normalizeWeights(value.criterion_weights);
  const expected = participants.map((_, i) => `user-${i + 1}`);
  const actual = Object.keys(value.participant_proximity_weights);
  if (actual.length !== expected.length || expected.some(id => !actual.includes(id))) throw new Error('Model kişi listesini doğru yorumlayamadı. Manuel ayarları kullanın.');
  if (Object.values(value.participant_proximity_weights).some(n => !Number.isFinite(n) || n < 0.5 || n > 2)) throw new Error('Model geçersiz kişi ağırlığı döndürdü.');
  if ((value.min_rating !== null && (!Number.isFinite(value.min_rating) || value.min_rating < 0 || value.min_rating > 5)) ||
      (value.max_duration_minutes !== null && (!Number.isFinite(value.max_duration_minutes) || value.max_duration_minutes < 1))) throw new Error('Model geçersiz filtre döndürdü.');
  const m = value.mobility, w = value.time_window;
  if (m && ([m.fairness, m.carbon].some(n => !Number.isFinite(n) || n < 0) || m.fairness + m.carbon > 80)) throw new Error('Yol önceliği önerisi geçersiz. Ayarları kendiniz seçebilirsiniz.');
  if (w && (!Number.isFinite(Date.parse(w.date)) || !(toMinutes(w.end) > toMinutes(w.start)) || !(w.step_minutes > 0) || (toMinutes(w.end) - toMinutes(w.start)) / w.step_minutes > MAX_STEPS)) throw new Error('Saat önerisi geçersiz. Günü ve saati kendiniz seçebilirsiniz.');
  return { ...value, criterion_weights: { rating: weights.rating * 100, cost: weights.cost * 100, proximity: weights.proximity * 100 } };
}

/** What applying the suggestion would change, in plain words; conditions are listed by conditionLines. */
export function suggestionChanges(s: Suggestion, preferences: Preferences, input: SearchInput): string[] {
  const lines: string[] = [];
  const next = normalizeWeights(s.criterion_weights), now = normalizeWeights(preferences.weights);
  const percent = (n: number) => `%${Math.round(n * 100)}`;
  if ((['rating', 'cost', 'proximity'] as const).some(key => percent(next[key]) !== percent(now[key]))) lines.push(`Önem sırası: puan ${percent(next.rating)}, fiyat ${percent(next.cost)}, yakınlık ${percent(next.proximity)}`);
  input.participants.forEach((p, i) => { const weight = s.participant_proximity_weights[`user-${i + 1}`]; if (weight !== undefined && weight !== p.delta_weight) lines.push(`${p.label}: ağırlığı ${weight.toLocaleString('tr-TR')}×`); });
  if (s.min_rating !== preferences.minRating) lines.push(s.min_rating === null ? 'En düşük puan sınırı kalkar' : `En düşük mekân puanı: ${s.min_rating.toLocaleString('tr-TR')}`);
  if (s.max_duration_minutes !== preferences.maxMinutes) lines.push(s.max_duration_minutes === null ? 'Yol süresi sınırı kalkar' : `En uzun yol: ${s.max_duration_minutes} dk`);
  const before = preferences.mobility || initialMobility, after = s.mobility;
  if (after && after.fairness !== before.fairness) lines.push(`Herkese adil yol süresi: ${mobilityLevel(after.fairness)}`);
  if (after && after.carbon !== before.carbon) lines.push(`Düşük karbon: ${mobilityLevel(after.carbon)}`);
  if (after && after.avoid_crowds !== before.avoid_crowds) lines.push(after.avoid_crowds ? 'Kalabalık saatlerden kaçınılır' : 'Kalabalık saatler dikkate alınmaz');
  if (s.accessible !== undefined && s.accessible !== Boolean(input.accessible)) lines.push(s.accessible ? 'Basamaksız erişim aranır' : 'Basamaksız erişim aranmaz');
  if (s.time_window !== undefined && JSON.stringify(s.time_window) !== JSON.stringify(input.timeWindow || null)) lines.push(s.time_window ? `Buluşma zamanı: ${windowTitle(s.time_window)}` : 'Saat aralığı kalkar');
  return lines;
}

/** The server sends its notes about the data together with what emptied the list; the reasons are told first. */
export function splitReasons(warnings: string[]): { reasons: string[]; notes: string[] } {
  const reason = /bütün mekânları eledi|puan koşul|arasında .*(?:sefer|kapalı)|yola çıkma zamanı geçti|basamaksız girişi|doğrulanamaz|Zorunlu koşul|Bütçe sınırı için|türlere uymuyor/;
  const reasons = warnings.filter(line => reason.test(line));
  return reasons.length ? { reasons, notes: warnings.filter(line => !reason.test(line)) } : { reasons: warnings, notes: [] };
}

/** Hours are compared only for people who come by public transport. In an empty room the default transport counts. */
export function anyoneByTransit({ participants, travelMode }: SearchInput): boolean {
  return (participants.length ? participants.map(p => p.travel_mode || travelMode) : [travelMode]).includes('transit');
}
/** Hours were asked for but no place has one: the server's sentence that says why must be read, so it does not go under the folded notes. */
export function splitNotes(warnings: string[], places: Recommendation[], hoursAsked: boolean): { open: string[]; folded: string[] } {
  if (!hoursAsked || !places.length || places.some(place => place.meeting_time)) return { open: [], folded: warnings };
  const why = warnings.filter(line => /saat önerilmedi|saatler karşılaştırılmadı/i.test(line));
  return why.length ? { open: why, folded: warnings.filter(line => !why.includes(line)) } : { open: warnings, folded: [] };
}

export type EmptyAction = 'conditions' | 'duration' | 'rating' | 'time' | 'accessible';
/** Which settings could bring places back: the active ones the server's reasons name, or every active one when none is named. */
export function emptyActions(reasons: string[], preferences: Preferences, input: SearchInput): EmptyAction[] {
  const c = preferences.conditions, text = reasons.join(' ');
  const active = ([
    ['conditions', Boolean(neverMatches(c) || c?.excluded_categories.length || c?.required_features.length), /doğrulanamaz|doğrulanmıyor|bütçe|türlere/i],
    ['duration', preferences.maxMinutes !== null, /süre sınırı/i],
    ['rating', preferences.minRating !== null, /puan koşul/i],
    ['time', Boolean(input.timeWindow), /\d arasında/],
    ['accessible', Boolean(input.accessible), /basamaksız/i],
  ] as Array<[EmptyAction, boolean, RegExp]>).filter(([, on]) => on);
  const named = active.filter(([, , pattern]) => pattern.test(text));
  return (named.length ? named : active).map(([action]) => action);
}

// Production rows come from Google or, for public transport with a meeting time, from the cities' open timetables.
const realProviders = ['google', 'gtfs'];
export function assertCompleteMatrix(users: string[], candidates: Candidate[], routes: RouteMetric[]): void {
  if (!candidates.length || candidates.some(c => c.provider !== 'google')) throw new Error('Doğrulanmış Google mekânı bulunamadı.');
  const pairs = new Set(routes.filter(r => realProviders.includes(r.provider) && Number.isFinite(r.duration_seconds) && r.duration_seconds >= 0 && Number.isFinite(r.distance_meters) && r.distance_meters >= 0).map(r => `${r.user_id}:${r.candidate_id}`));
  if (users.some(id => candidates.some(c => !pairs.has(`${id}:${c.id}`)))) throw new Error('Bazı rotalar tamamlanamadı. Yeniden denediğinizde yalnızca eksik rotalar hesaplanır.');
}

export function destinationOnlyUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'www.google.com' || parsed.pathname !== '/maps/dir/' || parsed.username || parsed.password || parsed.port) throw new Error('Yol tarifi bağlantısı doğrulanamadı.');
  if (!parsed.searchParams.get('destination')) throw new Error('Hedef konum eksik.');
  const safe = new URL('https://www.google.com/maps/dir/');
  for (const key of ['destination', 'destination_place_id', 'travelmode']) {
    const value = parsed.searchParams.get(key);
    if (value) safe.searchParams.set(key, value);
  }
  safe.searchParams.set('api', '1');
  return safe.toString();
}

export function priceLabel(price: number | null): string {
  return price === null ? 'Fiyat bilinmiyor; nötr kabul edildi.' : ['Ücretsiz', 'Ekonomik', 'Orta fiyat', 'Yüksek fiyat', 'Çok yüksek fiyat'][price] || 'Fiyat bilinmiyor; nötr kabul edildi.';
}

/** "15:20" -> "15:20'de": the ending follows the last number that is read aloud. */
export function atClock(time: string): string {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const n = minute || hour;
  const ending = n % 10 ? ['', 'de', 'de', 'te', 'te', 'te', 'da', 'de', 'de', 'da'][n % 10] : ({ 0: 'da', 10: 'da', 20: 'de', 30: 'da', 40: 'ta', 50: 'de' } as Record<number, string>)[n];
  return `${time}'${ending}`;
}

/** Departure and transfers of one person; empty when the server knows neither. */
export function tripDetail(p: Recommendation['per_user'][number]): string {
  const ride = p.rides === undefined || p.rides === null ? '' : p.rides === 0 ? 'yürüyerek' : p.rides === 1 ? 'aktarmasız' : `${p.rides - 1} aktarma`;
  return [p.leave_at ? `en geç ${atClock(p.leave_at)} çıkmalı` : '', ride].filter(Boolean).join(', ');
}

export function openingLine(hours?: string | null): string {
  return !hours ? '' : /^\d{1,2}:\d{2}/.test(hours) ? `O gün açık: ${hours}` : hours;
}
export const kilometres = (n: number) => `${n.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
export const kilos = (n: number) => `${n.toLocaleString('tr-TR', { maximumFractionDigits: Math.abs(n) < 0.1 ? 2 : 1 })} kg`;

/** One plain sentence instead of raw score components; what the user gave priority to comes first.
 * Only what counted is named: a criterion without weight, an unknown price or an uneven trip is no reason. */
export function friendlyReason(r: Recommendation): string {
  const b = r.score_breakdown, uneven = r.fairness?.label === 'Dengesiz';
  const parts = ([
    [b.mobility_fairness_component, uneven ? 0 : b.fairness_score, 'yol süreleri adil', 'yol süreleri oldukça adil'],
    [b.mobility_carbon_component, b.carbon_norm, 'grubun karbonu görece düşük', null],
    [b.rating_component, b.rating_norm, 'mekân puanı yüksek', 'puanı fena değil'],
    [r.candidate.price_level == null ? 0 : b.cost_component, b.cost_norm, 'fiyatı uygun', 'fiyatı makul'],
    [b.proximity_component, b.proximity_norm, 'herkese yakın', 'çoğu kişiye yakın'],
  ] as Array<[number | undefined, number | undefined, string, string | null]>)
    .map(([share = 0, value = 0, high, mid]) => share <= 0 ? null : value >= 0.75 ? high : value >= 0.5 ? mid : null).filter(Boolean) as string[];
  const shortest = Math.min(...r.per_user.map(u => u.raw_duration_minutes)), longest = longestTrip(r);
  const fair = longest - shortest > 10 ? `En uzun yol ${longest.toFixed(0)} dk, en kısa yol ${shortest.toFixed(0)} dk.` : parts.some(part => part.startsWith('yol süreleri')) ? '' : 'Yol süreleri birbirine yakın.';
  if (!parts.length) return `Seçtiğiniz tercihlere göre en dengeli seçenek. ${fair}`.trim();
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ve ${parts[parts.length - 1]}` : parts[0]!;
  return `${joined.charAt(0).toLocaleUpperCase('tr-TR')}${joined.slice(1)}. ${fair}`.trim();
}

/** From the trips themselves: `t_max_minutes` is rounded differently and could show another minute than the person's row. */
export const longestTrip = (r: Recommendation) => Math.max(...r.per_user.map(u => u.raw_duration_minutes));

/** The two short lines of a result card; everything else is in the place's details. */
export function tripLine(r: Recommendation): string {
  return `En uzun yol ${longestTrip(r).toFixed(0)} dk · ${r.fairness ? `fark ${r.fairness.spread_minutes.toFixed(0)} dk` : `ortalama ${r.t_avg_minutes.toFixed(0)} dk`}`;
}
export function factLine(r: Recommendation): string {
  const { rating, price_level } = r.candidate;
  return [rating > 0 ? `${ratingText(rating)} puan` : 'Puan bilinmiyor', price_level === null ? 'Fiyat bilinmiyor' : priceLabel(price_level),
    r.carbon ? `${kilos(r.carbon.group_co2_kg)} CO₂` : '', r.accessible_verified ? 'Erişilebilir giriş' : ''].filter(Boolean).join(' · ');
}
export const ratingText = (rating: number) => rating.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Where and when, for the group chat: never who comes or from where. */
export function shareText(r: Recommendation): string {
  return [r.candidate.name, r.candidate.address, r.meeting_time, `Yol tarifi: ${destinationOnlyUrl(r.directions_url)}`].filter(Boolean).join('\n');
}
