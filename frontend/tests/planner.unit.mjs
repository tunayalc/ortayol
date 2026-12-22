import assert from 'node:assert/strict'
import test from 'node:test'
import { planSearchInput, rebalanceWeights } from '../src/planner.js'
import { categories, MAX_CATEGORIES } from '../src/catalog.js'
import {
  carriedSettings, defaultWindow, describeChanges, effectiveWeights, emptyReasons, friendlyReason, initialMobility, needsNewSearch, rideText,
  turkeyNow, usableSlots, widerWindow, windowProblem, wishSettings, withPriority,
} from '../src/meeting.js'

const handoff = { city: ' Ankara ', group_size: 3, category: 'cafe', criterion_weights: { rating: 20, cost: 60, proximity: 20 } }
test('plan transfer creates only a fresh editable draft, not a paid scenario', () => {
  const input = structuredClone(handoff)
  const next = planSearchInput(input)
  assert.equal(next.city, 'Ankara')
  assert.equal(next.participants.length, 3)
  assert.ok(next.participants.every(p => p.value === '' && p.delta_weight === 1))
  assert.deepEqual(input, handoff)
  assert.equal(next.scenario_id, undefined)
  next.weights.rating = 99
  assert.equal(input.criterion_weights.rating, 20)
})
test('plan transfer rejects invalid or over-capacity inputs', () => {
  for (const patch of [{ group_size: 9 }, { group_size: 2.5 }, { category: 'unknown' }, { city: '' }, { criterion_weights: { rating: NaN, cost: 0, proximity: 0 } }]) {
    assert.throws(() => planSearchInput({ ...handoff, ...patch }))
  }
})

test('moving one criterion moves the others so the total stays 100', () => {
  const next = rebalanceWeights({ rating: 34, cost: 33, proximity: 33 }, 'cost', 10)
  assert.equal(next.cost, 10)
  assert.equal(next.rating + next.cost + next.proximity, 100)
  assert.ok(next.rating > 34 && next.proximity > 33)
  assert.deepEqual(rebalanceWeights({ rating: 0, cost: 50, proximity: 0 }, 'cost', 20), { rating: 40, cost: 20, proximity: 40 })
  assert.deepEqual(rebalanceWeights({ rating: 34, cost: 33, proximity: 33 }, 'rating', 100), { rating: 100, cost: 0, proximity: 0 })
})
test('catalog offers many event types, grouped, with a selection limit', () => {
  assert.ok(categories.length >= 40 && MAX_CATEGORIES === 5)
  for (const id of ['paintball', 'bowling', 'escape_room', 'go_kart', 'cinema']) assert.ok(categories.some(item => item.id === id))
  assert.equal(planSearchInput({ ...handoff, category: 'paintball' }).category, 'paintball')
})

const now = { date: '2026-12-23', minutes: 14 * 60 + 5 }  // a Wednesday
const window = { date: '2026-12-26', start: '14:00', end: '19:00', step_minutes: 60 }
test('the default window is next Saturday in Turkey, also around midnight', () => {
  assert.deepEqual(turkeyNow(Date.parse('2026-12-22T21:30:00Z')), { date: '2026-12-23', minutes: 30 })
  assert.deepEqual(defaultWindow('2026-12-23'), window)
  assert.equal(defaultWindow('2026-12-27').date, '2027-01-02')
  const saturday = defaultWindow('2026-12-26').date  // never a day that may already be over
  assert.ok(saturday > '2026-12-26')
})
test('a window is checked before it is sent', () => {
  const field = patch => windowProblem({ ...window, ...patch }, now)?.field
  assert.equal(windowProblem(null, now), null)
  assert.equal(field({}), undefined)
  assert.equal(field({ date: '' }), 'date')
  assert.equal(field({ date: '2026-12-22' }), 'date')
  assert.equal(field({ date: '2027-02-21' }), undefined)
  assert.equal(field({ date: '2027-02-22' }), 'date')
  assert.equal(field({ start: '' }), 'start')
  assert.equal(field({ end: '14:00' }), 'end')
  assert.equal(field({ start: '10:00', end: '18:30', step_minutes: 30 }), undefined)
  assert.equal(field({ start: '10:00', end: '19:00', step_minutes: 30 }), 'step')
  assert.equal(field({ date: now.date, start: '10:00', end: '14:00' }), 'start')
  assert.deepEqual(usableSlots({ ...window, date: now.date, start: '13:00', end: '16:00' }, now), ['15:00', '16:00'])
})
test('a wider window stays within the limits and ends when there is nothing to widen', () => {
  const wide = widerWindow({ ...window, step_minutes: 30 })
  assert.deepEqual([wide.start, wide.end, wide.step_minutes], ['10:00', '22:00', 60])
  assert.equal(windowProblem(wide, now), null)
  assert.equal(widerWindow(wide), null)
})
test('fairness and carbon never take more than 80 of 100 together', () => {
  assert.deepEqual(initialMobility, { fairness: 30, carbon: 0, avoid_crowds: false })
  assert.deepEqual(withPriority({ fairness: 50, carbon: 0, avoid_crowds: true }, 'carbon', 50), { fairness: 30, carbon: 50, avoid_crowds: true })
  const real = effectiveWeights({ rating: 34, cost: 33, proximity: 33 }, { fairness: 30, carbon: 20 })
  assert.ok(Math.abs(Object.values(real).reduce((a, b) => a + b, 0) - 1) < 1e-9)
  assert.ok(Math.abs(real.rating - 0.17) < 1e-9)
})
const none = { budget_limit: null, excluded_categories: [], required_features: [] }
const form = { criterion_weights: { rating: 34, cost: 33, proximity: 33 }, participant_proximity_weights: {}, min_rating: null, max_duration_minutes: null,
  conditions: none, mobility: initialMobility, accessible: false, time_window: window }
const suggestion = { criterion_weights: form.criterion_weights, participant_proximity_weights: { 'user-1': 1 }, min_rating: null, max_duration_minutes: null, conditions: none }
test('a wish changes only what it names; the rest of the form stays', () => {
  const people = [{ id: 'user-1', label: 'Ayşe', delta_weight: 1 }]
  const same = wishSettings({ ...suggestion, mobility: null, accessible: null, time_window: null }, form)
  assert.deepEqual([same.mobility, same.accessible, same.time_window], [initialMobility, false, window])
  assert.deepEqual(describeChanges(form, same, people), [])
  assert.equal(needsNewSearch(form, same), false)
  const anyTime = wishSettings({ ...suggestion, time_window: null, changed_fields: ['time_window'] }, form)
  assert.equal(anyTime.time_window, null)
  assert.deepEqual(describeChanges(form, anyTime, people), ['Saat aralığı kaldırılacak'])
  // A half-filled window in the form is still described in words.
  assert.match(describeChanges({ ...form, time_window: { ...window, date: '' } }, { ...same, time_window: window }, people)[0], /\(şu an eksik\)$/)
  const next = wishSettings({ ...suggestion, min_rating: 4, participant_proximity_weights: { 'user-1': 2 }, mobility: { fairness: 50, carbon: 0, avoid_crowds: true },
    conditions: { ...none, excluded_categories: ['museum'], required_features: ['accessible'] } }, form)
  assert.equal(next.accessible, true)
  assert.equal(needsNewSearch(form, next), true)
  assert.deepEqual(describeChanges(form, next, people), ['Herkese adil yol süresi: Çok önemli (şu an Önemli)', 'Kalabalık saatlerden kaçınma: açık (şu an kapalı)',
    'Basamaksız erişim: gerekli (şu an gerekli değil)', 'Ayşe ağırlığı: 2× (şu an 1×)', 'En az puan: 4 (şu an sınır yok)', 'Müze olmayacak'])
  // The same need is told once; dropping only the condition is still told.
  assert.deepEqual(describeChanges(next, { ...next, conditions: none }, []), ['Müze yeniden olabilir', 'Erişilebilirlik zorunluluğu kaldırılacak'])
})
test('a plan carries only what it mentions', () => {
  const silent = planSearchInput(handoff)
  assert.deepEqual([silent.mobility, silent.accessible, silent.time_window], [null, null, null])
  assert.deepEqual(carriedSettings(handoff), [])
  const told = { ...handoff, mobility: { fairness: 50, carbon: 0, avoid_crowds: false }, accessible: true, time_window: window }
  assert.deepEqual(planSearchInput(told).time_window, window)
  assert.deepEqual(carriedSettings(told), ['Saat aralığı: Cumartesi 26 Aralık, 14:00–19:00, saatte bir', 'Herkese adil yol süresi: Çok önemli', 'Düşük karbon: Önemsiz', 'Basamaksız erişim: gerekli'])
  assert.equal(planSearchInput({ ...handoff, conditions: { ...none, required_features: ['accessible'] } }).accessible, true)
})
test('an empty result tells what ruled the places out before notes about the data', () => {
  const note = "Ayşe için bu saatlerde tarifede uygun sefer bulunamadı; süresi Google'dan alındı ve saate göre değişmez."
  const reasons = ['14:00–19:00 arasında Herkes için aynı saatte uyan toplu taşıma seferi bulunamadı. Başka bir saat aralığı veya ulaşım biçimi deneyin.',
    'En fazla süre sınırı (10 dk) bütün mekânları eledi; en kısa seçenekte en uzun yol 24 dk.', "3 mekânın basamaksız girişi Google'da doğrulanmıyor.",
    'Sessizlik ve alkolsüz mekân koşulları veri kaynağından doğrulanamaz; bu koşullarla mekân önerilemez.']
  assert.deepEqual(emptyReasons([note, ...reasons]), { reasons, notes: [note] })
  assert.deepEqual(emptyReasons([note]), { reasons: [note], notes: [] })
  assert.deepEqual(emptyReasons([]), { reasons: [], notes: [] })
})
test('the reason names what decided and never invents a price', () => {
  const item = { candidate: { price_level: null }, criterion_weights: { rating: 0.2, cost: 0.6, proximity: 0.2 }, per_user: [{ raw_duration_minutes: 20 }, { raw_duration_minutes: 24 }],
    fairness: { label: 'Çok adil' }, score_breakdown: { rating_norm: 0.4, cost_norm: 0.5, proximity_norm: 0.3, fairness_score: 0.95, carbon_norm: 0.9 } }
  assert.equal(friendlyReason(item, { fairness: 50, carbon: 30 }), 'Yol süreleri adil ve grubun karbonu görece düşük. Yol süreleri birbirine yakın.')
  assert.doesNotMatch(friendlyReason(item, null), /fiyat|adil|karbon/i)
  assert.deepEqual([0, 1, 2, 3, null].map(rideText), ['yürüyerek', 'aktarmasız', '1 aktarma', '2 aktarma', ''])
})
