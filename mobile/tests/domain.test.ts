import assert from 'node:assert/strict';
import test from 'node:test';
import { anyoneByTransit, assertCompleteMatrix, atClock, categories, emptyActions, factLine, friendlyReason, initialPreferences, MAX_CATEGORIES, mobilityLevel, openingLine, participantProblem, profileOf, profiles, rebalanceWeights, setMobilityLevel, settingsLine, shareText, splitNotes, splitReasons, suggestionChanges, travelModes, tripDetail, tripLine, weightLabel, destinationOnlyUrl, inputKey, makeParticipants, normalizeWeights, participantWeights, priceLabel, validateParticipants, validateSuggestion } from '../src/domain';
import { conditionLines, neverMatches } from '../src/conditions';
import type { Candidate, Recommendation, SearchInput, Suggestion, UserConditions } from '../src/types';

test('criterion weights normalize; zero, negative and non-finite rejected', () => {
  assert.deepEqual(normalizeWeights({ rating: 2, cost: 1, proximity: 1 }), { rating: 0.5, cost: 0.25, proximity: 0.25 });
  for (const rating of [-1, Infinity, NaN]) assert.throws(() => normalizeWeights({ rating, cost: 1, proximity: 1 }));
  assert.throws(() => normalizeWeights({ rating: 0, cost: 0, proximity: 0 }));
  assert.throws(() => normalizeWeights({ rating: 1e308, cost: 1e308, proximity: 1e308 }));
});
test('balanced people reset and 2x preference retain independent person ids', () => {
  const people = makeParticipants(3);
  assert.deepEqual(participantWeights(people), { 'user-1': 1, 'user-2': 1, 'user-3': 1 });
  people[0]!.delta_weight = 2;
  assert.equal(participantWeights(people)['user-1'], 2);
});
test('location/name changes invalidate matrix; delta changes do not', () => {
  const input: SearchInput = { city: 'Ankara', category: 'cafe', participants: makeParticipants(3) };
  const key = inputKey(input);
  input.participants[0]!.delta_weight = 2;
  assert.equal(inputKey(input), key);
  input.participants[0]!.value = '39.92,32.85';
  assert.notEqual(inputKey(input), key);
});
test('participant limits, empty locations and infinite delta rejected', () => {
  const people = makeParticipants(3);
  assert.throws(() => validateParticipants(people));
  people.forEach(p => p.value = '39.92,32.85');
  validateParticipants(people);
  assert.throws(() => validateParticipants(people, 2));
  people[1]!.delta_weight = Infinity;
  assert.throws(() => validateParticipants(people));
});
test('a problem names the person and the field, so that it can be shown there', () => {
  const people = makeParticipants(3).map(p => ({ ...p, value: '39.92,32.85' }));
  assert.equal(participantProblem(people), null);
  const of = (index: number, patch: Partial<typeof people[number]>) => { const { message: _, ...where } = participantProblem(people.map((p, i) => i === index ? { ...p, ...patch } : p))!; return where; };
  assert.deepEqual(of(2, { label: ' ' }), { index: 2, field: 'name' });
  assert.deepEqual(of(1, { value: '' }), { index: 1, field: 'place' });
  assert.deepEqual(of(1, { delta_weight: 3 }), { index: 1, field: null });
  assert.match(participantProblem(people.slice(0, 1))!.message, /2 ile 8 arasında/);
});
test('AI suggestion is a preview and must match every known person', () => {
  const people = makeParticipants(2);
  const suggestion: Suggestion = { criterion_weights: { rating: 20, cost: 60, proximity: 20 }, participant_proximity_weights: { 'user-1': 2, 'user-2': 1 }, min_rating: null, max_duration_minutes: null, explanation: '', warnings: [], source: 'ollama', model: 'llama3:8b' };
  assert.equal(validateSuggestion(suggestion, people).participant_proximity_weights['user-1'], 2);
  assert.equal(people[0]!.delta_weight, 1);
  assert.throws(() => validateSuggestion({ ...suggestion, participant_proximity_weights: { stranger: 2 } }, people));
  assert.throws(() => validateSuggestion({ ...suggestion, min_rating: 6 }, people));
});
test('destination links strip origins and other location parameters', () => {
  const result = new URL(destinationOnlyUrl('https://www.google.com/maps/dir/?api=1&destination=39.9,32.8&origin=private&waypoints=private&destination_place_id=place-1'));
  assert.equal(result.searchParams.get('origin'), null);
  assert.equal(result.searchParams.get('waypoints'), null);
  assert.equal(result.searchParams.get('destination_place_id'), 'place-1');
  for (const url of ['javascript:alert(1)', 'https://www.google.com.evil.test/maps/dir/?destination=x', 'https://user@www.google.com/maps/dir/?destination=x']) assert.throws(() => destinationOnlyUrl(url));
});
test('full genuine-provider route matrix required; partial or synthetic is not success', () => {
  const candidates = [{ id: 'p1', provider: 'google' }] as Candidate[];
  const route = { user_id: 'user-1', candidate_id: 'p1', duration_seconds: 60, distance_meters: 100, provider: 'google' };
  assertCompleteMatrix(['user-1'], candidates, [route]);
  assert.throws(() => assertCompleteMatrix(['user-1', 'user-2'], candidates, [route]));
  // Public transport with a meeting time comes from the cities' timetables, alone or beside Google's rows.
  assertCompleteMatrix(['user-1'], candidates, [{ ...route, provider: 'gtfs' }]);
  assertCompleteMatrix(['user-1', 'user-2'], candidates, [route, { ...route, user_id: 'user-2', provider: 'gtfs' }]);
  for (const provider of ['synthetic', 'osrm']) {
    assert.throws(() => assertCompleteMatrix(['user-1'], candidates, [{ ...route, provider }]));
    assert.throws(() => assertCompleteMatrix(['user-1', 'user-2'], candidates, [{ ...route, provider: 'gtfs' }, { ...route, user_id: 'user-2', provider }]));
  }
  assert.throws(() => assertCompleteMatrix(['user-1'], candidates, [{ ...route, duration_seconds: NaN }]));
});
test('unknown prices are neutral, not free', () => {
  assert.match(priceLabel(null), /nötr/);
  assert.equal(priceLabel(0), 'Ücretsiz');
});

test('moving one criterion moves the others and keeps the total at 100', () => {
  const next = rebalanceWeights({ rating: 34, cost: 33, proximity: 33 }, 'cost', 10);
  assert.equal(next.cost, 10);
  assert.equal(next.rating + next.cost + next.proximity, 100);
  assert.ok(next.rating > 34 && next.proximity > 33);
  assert.deepEqual(rebalanceWeights({ rating: 0, cost: 50, proximity: 0 }, 'cost', 20), { rating: 40, cost: 20, proximity: 40 });
});
test('catalog has many grouped event types and each person can use their own transport', () => {
  assert.ok(categories.length >= 40 && MAX_CATEGORIES === 5);
  for (const id of ['paintball', 'bowling', 'escape_room', 'go_kart']) assert.ok(categories.some(c => c.id === id));
  assert.deepEqual(travelModes.map(m => m.id), ['driving', 'transit', 'walking', 'bicycling']);
  const input: SearchInput = { city: 'Ankara', category: 'cafe', participants: makeParticipants(2) };
  const key = inputKey(input);
  input.participants[0]!.travel_mode = 'transit';
  assert.notEqual(inputKey(input), key);
  const other: SearchInput = { ...input, categories: ['cafe', 'bowling'] };
  assert.notEqual(inputKey(other), inputKey(input));
});

const conditions = (value: Partial<UserConditions>): UserConditions => ({ budget_limit: null, excluded_categories: [], required_features: [], ...value });
const suggestion: Suggestion = { criterion_weights: { rating: 34, cost: 33, proximity: 33 }, participant_proximity_weights: { 'user-1': 1, 'user-2': 1 }, min_rating: null, max_duration_minutes: null, explanation: '', warnings: [], source: 'rules', model: '' };
const window = { date: '2026-12-26', start: '14:00', end: '19:00', step_minutes: 30 };

test('another day or hour keeps the places; turning the window on or off does not', () => {
  const input: SearchInput = { city: 'İzmir', category: 'cafe', participants: makeParticipants(2), timeWindow: window };
  assert.equal(inputKey({ ...input, timeWindow: { ...window, date: '2026-12-27', end: '18:00' } }), inputKey(input));
  assert.notEqual(inputKey({ ...input, timeWindow: null }), inputKey(input));
  assert.notEqual(inputKey({ ...input, accessible: true }), inputKey(input));
});
test('fairness counts by default and the two priorities never pass 80 together', () => {
  assert.deepEqual(initialPreferences.mobility, { fairness: 30, carbon: 0, avoid_crowds: false });
  assert.deepEqual(setMobilityLevel({ fairness: 50, carbon: 0, avoid_crowds: true }, 'carbon', 50), { fairness: 30, carbon: 50, avoid_crowds: true });
  assert.deepEqual([0, 20, 30, 50, 60].map(mobilityLevel), ['Önemsiz', 'Önemli', 'Önemli', 'Çok önemli', 'Çok önemli']);
});
test('a wish is previewed as plain changes and only what differs is listed', () => {
  const input: SearchInput = { city: 'İzmir', category: 'cafe', participants: makeParticipants(2), timeWindow: null };
  assert.deepEqual(suggestionChanges(suggestion, initialPreferences, input), []);
  const wished: Suggestion = { ...suggestion, mobility: { fairness: 50, carbon: 30, avoid_crowds: true }, accessible: true, time_window: window, max_duration_minutes: 40, participant_proximity_weights: { 'user-1': 2, 'user-2': 1 } };
  assert.deepEqual(suggestionChanges(wished, initialPreferences, input), ['Kişi 1: ağırlığı 2×', 'En uzun yol: 40 dk', 'Herkese adil yol süresi: Çok önemli', 'Düşük karbon: Önemli',
    'Kalabalık saatlerden kaçınılır', 'Basamaksız erişim aranır', 'Buluşma zamanı: Cumartesi 26 Aralık, 14:00–19:00']);
  assert.deepEqual(suggestionChanges({ ...suggestion, time_window: null, accessible: false }, initialPreferences, { ...input, accessible: true, timeWindow: window }), ['Basamaksız erişim aranmaz', 'Saat aralığı kalkar']);
  validateSuggestion(wished, makeParticipants(2));
  assert.throws(() => validateSuggestion({ ...wished, mobility: { fairness: 60, carbon: 30, avoid_crowds: false } }, makeParticipants(2)));
  assert.throws(() => validateSuggestion({ ...wished, time_window: { ...window, end: '14:00' } }, makeParticipants(2)));
  assert.throws(() => validateSuggestion({ ...wished, time_window: { ...window, start: '08:00', step_minutes: 15 } }, makeParticipants(2)));
});
test('conditions that Google cannot check are named before a search; step-free access is not one of them', () => {
  assert.equal(neverMatches(conditions({ required_features: ['accessible'], excluded_categories: ['bar'] })), null);
  assert.match(neverMatches(conditions({ required_features: ['quiet'], budget_limit: { amount: 300, scope: 'per_person', currency: 'TRY' } }))!, /TL bütçesi, sessizlik/);
  const lines = conditionLines(conditions({ required_features: ['accessible', 'quiet'] })).join(' ');
  assert.match(lines, /Google'da doğrulanmış girişi olan mekânlar gösterilir/);
  assert.doesNotMatch(lines, /erişim[^.]*Kaynakta doğrulanamıyor/);
});
test('an empty result offers the setting that emptied it', () => {
  const input: SearchInput = { city: 'İzmir', category: 'cafe', participants: makeParticipants(2), timeWindow: window, accessible: true };
  const all = { ...initialPreferences, minRating: 4.5, maxMinutes: 20, conditions: conditions({ required_features: ['quiet'] }) };
  assert.deepEqual(emptyActions(['3 mekân en az 4.5 puan koşuluna uymadı.'], all, input), ['rating']);
  assert.deepEqual(emptyActions(['En fazla süre sınırı (20 dk) bütün mekânları eledi; en kısa seçenekte en uzun yol 31 dk.'], all, input), ['duration']);
  assert.deepEqual(emptyActions(["2 mekânın basamaksız girişi Google'da doğrulanmıyor."], initialPreferences, input), ['accessible']);
  assert.deepEqual(emptyActions(['14:00–19:00 arasında Herkes için aynı saatte uyan toplu taşıma seferi bulunamadı.'], initialPreferences, input), ['time']);
  assert.deepEqual(emptyActions([], { ...initialPreferences, minRating: 4 }, { ...input, timeWindow: null, accessible: false }), ['rating']);
});
test('what emptied the list is told before the notes about the data', () => {
  const credit = 'Toplu taşıma süreleri İzmir Büyükşehir Belediyesi Açık Veri sefer verisiyle, buluşma saatinde orada olacak şekilde hesaplandı; yürüme, bekleme ve aktarma dahil, gecikmeler dahil değil.';
  const notes = [credit, "Araç, yürüme ve bisiklet süreleri saatler arasında değişmez. Google'dan alınan süreler Cumartesi 26 Aralık, 16:00 buluşmasına göredir.", 'İZBAN ve vapur seferleri hesaba katılmadı; güncel açık verileri yok.'];
  for (const reason of ['14:00–19:00 arasında Ayşe için toplu taşıma seferi bulunamadı. Başka bir saat aralığı veya ulaşım biçimi deneyin.', 'En fazla süre sınırı (5 dk) bütün mekânları eledi; en kısa seçenekte en uzun yol 34 dk.',
    '14:00–18:00 arasındaki saatlere yetişmek için yola çıkma zamanı geçti. Daha geç bir saat aralığı veya başka bir gün seçin.', "3 mekân Google'daki çalışma saatlerine göre 14:00–19:00 arasında kapalı.", '2 mekân en az 4.5 puan koşuluna uymadı.', "3 mekânın basamaksız girişi Google'da doğrulanmıyor.",
    'Sessizlik ve alkolsüz mekân koşulları veri kaynağından doğrulanamaz; bu koşullarla mekân önerilemez.', 'Bütçe sınırı için mekânlara kişi başı TL tutarı girilmeli; Google TL fiyatı vermez.', 'Bulunan mekânlar seçtiğiniz türlere uymuyor.'])
    assert.deepEqual(splitReasons([...notes, reason]), { reasons: [reason], notes });
  assert.deepEqual(splitReasons([credit]), { reasons: [credit], notes: [] }, 'nothing is hidden when no reason is recognised');
});
test('departure, transfers and opening hours read naturally and stay silent when unknown', () => {
  assert.deepEqual(['15:20', '15:30', '15:40', '15:00', '09:05', '16:06', '10:00', '00:00'].map(atClock), ["15:20'de", "15:30'da", "15:40'ta", "15:00'te", "09:05'te", "16:06'da", "10:00'da", "00:00'da"]);
  const person = { user_id: 'user-1', label: 'Kişi 1', raw_duration_minutes: 40, distance_km: 5 };
  assert.equal(tripDetail({ ...person, leave_at: '15:20', rides: 3 }), "en geç 15:20'de çıkmalı, 2 aktarma");
  assert.equal(tripDetail({ ...person, leave_at: null, rides: 0 }), 'yürüyerek');
  assert.equal(tripDetail({ ...person, rides: 1 }), 'aktarmasız');
  assert.equal(tripDetail(person), '');
  assert.deepEqual(['10:00–22:00', 'O gün kapalı', null].map(openingLine), ['O gün açık: 10:00–22:00', 'O gün kapalı', '']);
});

const result = { rank: 1, score: 0.8, t_avg_minutes: 20, t_max_minutes: 32, directions_url: 'https://www.google.com/maps/dir/?api=1&destination=38.4,27.1&origin=39.9,32.8', candidate: { name: 'Kordon Kahve', address: 'Alsancak, İzmir', price_level: 1 }, meeting_time: 'Cumartesi 26 Aralık, 18:30',
  per_user: [{ user_id: 'user-1', label: 'Ayşe', raw_duration_minutes: 32, distance_km: 5 }, { user_id: 'user-2', label: 'Can', raw_duration_minutes: 27, distance_km: 4 }],
  score_breakdown: { rating_component: 0.3, cost_component: 0.2, proximity_component: 0.1, rating_norm: 0.8, cost_norm: 0.6, proximity_norm: 0.4 } } as unknown as Recommendation;
test('a card says the longest way, the difference and the facts of the place in two short lines', () => {
  assert.equal(tripLine(result), 'En uzun yol 32 dk · ortalama 20 dk');
  assert.equal(tripLine({ ...result, fairness: { jain_index: 0.9, spread_minutes: 5, label: 'Makul' } }), 'En uzun yol 32 dk · fark 5 dk');
  assert.equal(factLine({ ...result, candidate: { ...result.candidate, rating: 4.7 }, carbon: { group_co2_kg: 1.62, car_baseline_kg: 4, saved_vs_car_kg: 2 }, accessible_verified: true }), `4,7 puan · ${priceLabel(1)} · 1,6 kg CO₂ · Erişilebilir giriş`);
  assert.equal(factLine({ ...result, candidate: { ...result.candidate, rating: 0, price_level: null } }), 'Puan bilinmiyor · Fiyat bilinmiyor');
});
test('a closed row tells the settings inside it', () => {
  assert.equal(settingsLine(initialPreferences), 'Puan %34, Fiyat %33, Yakınlık %33');
  assert.equal(settingsLine({ ...initialPreferences, minRating: 4.5, maxMinutes: 30 }), 'Puan %34, Fiyat %33, Yakınlık %33 · en az 4,5 puan · en çok 30 dk');
  assert.deepEqual([1, 0.5, 2].map(weightLabel), ['Normal', 'Ağırlık 0,5×', 'Ağırlık 2×']);
  for (const profile of profiles) { assert.equal(profileOf({ ...profile.weights }), profile.label); assert.ok(profile.hint.length <= 24, 'one short line'); }
  assert.equal(profileOf({ rating: 50, cost: 25, proximity: 25 }), undefined);
});
test('the shared text says where and when, never who or from where', () => {
  const text = shareText(result);
  assert.match(text, /^Kordon Kahve\nAlsancak, İzmir\nCumartesi 26 Aralık, 18:30\nYol tarifi: https:\/\/www\.google\.com/);
  assert.doesNotMatch(text, /Ayşe|Can|origin|39\.9/);
  assert.doesNotMatch(shareText({ ...result, meeting_time: null }), /null|18:30/);
});
test('the reason names fairness and carbon first when they were given priority', () => {
  assert.equal(friendlyReason(result), 'Mekân puanı yüksek ve fiyatı makul. Yol süreleri birbirine yakın.');
  const b = { ...result.score_breakdown, mobility_fairness_component: 0.3, fairness_score: 0.9, mobility_carbon_component: 0.1, carbon_norm: 0.6 };
  assert.equal(friendlyReason({ ...result, score_breakdown: { ...b, carbon_norm: 0.8 } }), 'Yol süreleri adil, grubun karbonu görece düşük, mekân puanı yüksek ve fiyatı makul.');
  assert.equal(friendlyReason({ ...result, score_breakdown: b }), 'Yol süreleri adil, mekân puanı yüksek ve fiyatı makul.', 'middling carbon is no reason');
});
test('the reason never praises an uneven trip, an unknown price or a criterion without weight', () => {
  const b = { ...result.score_breakdown, mobility_fairness_component: 0.2, fairness_score: 0.6 };
  const uneven = { ...result, t_max_minutes: 34, fairness: { jain_index: 0.75, spread_minutes: 30, label: 'Dengesiz' }, per_user: [{ ...result.per_user[0]!, raw_duration_minutes: 34 }, { ...result.per_user[1]!, raw_duration_minutes: 4 }], score_breakdown: b };
  assert.equal(friendlyReason(uneven), 'Mekân puanı yüksek ve fiyatı makul. En uzun yol 34 dk, en kısa yol 4 dk.');
  assert.equal(friendlyReason({ ...result, candidate: { ...result.candidate, price_level: null } }), 'Mekân puanı yüksek. Yol süreleri birbirine yakın.');
  assert.equal(friendlyReason({ ...result, score_breakdown: { ...result.score_breakdown, rating_component: 0, cost_component: 0 } }), 'Seçtiğiniz tercihlere göre en dengeli seçenek. Yol süreleri birbirine yakın.');
});

test('hours are compared only when somebody comes by public transport', () => {
  const input = (travelMode: SearchInput['travelMode'], ...modes: (SearchInput['travelMode'] | '')[]): SearchInput =>
    ({ city: 'İzmir', category: 'cafe', travelMode, participants: modes.map((travel_mode, i) => ({ label: `Kişi ${i + 1}`, value: '', delta_weight: 1, travel_mode })) });
  assert.equal(anyoneByTransit(input('driving', '', '')), false);
  assert.equal(anyoneByTransit(input('driving', '', 'transit')), true);
  assert.equal(anyoneByTransit(input('transit', '', 'driving')), true);
  assert.equal(anyoneByTransit(input('transit', 'walking', 'driving')), false, 'nobody uses the default');
  assert.equal(anyoneByTransit(input('transit')), true, 'an empty room has only the default');
});
test('why no hour was suggested is not hidden under the notes', () => {
  const place = (meeting_time?: string) => ({ meeting_time }) as Recommendation;
  const why = 'Grupta toplu taşıma kullanan olmadığı için saat önerilmedi.', other = 'Süreler tarifeden hesaplandı.';
  assert.deepEqual(splitNotes([other, why], [place()], true), { open: [why], folded: [other] });
  assert.deepEqual(splitNotes([other], [place()], true), { open: [other], folded: [] }, 'an unknown sentence is shown rather than lost');
  assert.deepEqual(splitNotes([other, why], [place(), place('Cumartesi 16:00')], true), { open: [], folded: [other, why] });
  assert.deepEqual(splitNotes([other], [place()], false), { open: [], folded: [other] });
  assert.deepEqual(splitNotes([why], [], true), { open: [], folded: [why] }, 'an empty list has its own explanation');
});
