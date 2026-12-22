import assert from 'node:assert/strict';
import test from 'node:test';
import { initialPreferences, makeParticipants } from '../src/domain';
import { briefProblems, briefWithForm, choiceLine, emptyBrief, onlyMentioned, planSearchInput, planLines, wishLines, type PlanHandoff } from '../src/planner';
import type { Preferences, SearchInput } from '../src/types';

const handoff: PlanHandoff = { city: 'Ankara', group_size: 3, category: 'cafe', criterion_weights: { rating: 20, cost: 60, proximity: 20 } };
test('optional plan handoff is a clean draft, with no coordinates or stale filters', () => {
  const next = planSearchInput(handoff, 8);
  assert.equal(next.input.city, 'Ankara');
  assert.equal(next.input.participants.length, 3);
  assert.ok(next.input.participants.every(p => p.value === '' && p.delta_weight === 1));
  assert.equal(next.preferences.minRating, null);
  assert.equal(next.preferences.maxMinutes, null);
  assert.deepEqual(next.preferences.weights, handoff.criterion_weights);
  next.preferences.weights.cost = 90;
  assert.equal(handoff.criterion_weights.cost, 60);
});
test('plan handoff rejects unsupported group and invalid weights', () => {
  assert.throws(() => planSearchInput({ ...handoff, group_size: 9 }, 8));
  assert.throws(() => planSearchInput({ ...handoff, criterion_weights: { rating: NaN, cost: 1, proximity: 1 } }, 8));
});

test('conditions survive handoff without sharing mutable state', () => {
  const source: PlanHandoff = { ...handoff, conditions: { budget_limit: { amount: 2000, currency: 'TRY', scope: 'group' }, excluded_categories: ['museum'], required_features: [] } };
  const next = planSearchInput(source, 8);
  assert.equal(next.preferences.conditions?.budget_limit?.scope, 'group');
  next.preferences.conditions!.budget_limit!.amount = 3000;
  next.preferences.conditions!.excluded_categories.push('park');
  assert.equal(source.conditions!.budget_limit!.amount, 2000);
  assert.deepEqual(source.conditions!.excluded_categories, ['museum']);
  assert.throws(() => planSearchInput({ ...source, conditions: { ...source.conditions!, budget_limit: { amount: NaN, currency: 'TRY', scope: 'group' } } }, 8));
});

const saturday = { date: '2027-01-09', start: '13:00', end: '18:00', step_minutes: 30 };
const form: { input: SearchInput; preferences: Preferences } = {
  input: { city: 'İzmir', category: 'cafe', travelMode: 'transit', accessible: true, timeWindow: saturday, participants: makeParticipants(2) },
  preferences: { ...initialPreferences, minRating: 4, mobility: { fairness: 50, carbon: 30, avoid_crowds: true } },
};
test('a plan that says nothing about them keeps transport, time, access and priorities of the form', () => {
  for (const silent of [handoff, { ...handoff, mobility: null, accessible: null, time_window: null }]) {
    const next = planSearchInput(silent, 8, form);
    assert.equal(next.input.travelMode, 'transit');
    assert.equal(next.input.accessible, true);
    assert.deepEqual(next.input.timeWindow, saturday);
    assert.deepEqual(next.preferences.mobility, form.preferences.mobility);
    assert.equal(next.preferences.minRating, null);
    next.input.timeWindow!.start = '15:00'; next.preferences.mobility!.fairness = 0;
    assert.equal(saturday.start, '13:00');
    assert.equal(form.preferences.mobility!.fairness, 50);
  }
  assert.deepEqual(planSearchInput(handoff, 8).preferences.mobility, initialPreferences.mobility);
  assert.equal(planSearchInput(handoff, 8).input.timeWindow, null);
});
test('what the plan does say replaces the form, including a plain no', () => {
  const mobility = { fairness: 0, carbon: 50, avoid_crowds: false }, sunday = { ...saturday, date: '2027-01-10' };
  const next = planSearchInput({ ...handoff, mobility, accessible: false, time_window: sunday }, 8, form);
  assert.deepEqual(next.preferences.mobility, mobility);
  assert.equal(next.input.accessible, false);
  assert.deepEqual(next.input.timeWindow, sunday);
  assert.throws(() => planSearchInput({ ...handoff, mobility: { fairness: 60, carbon: 50, avoid_crowds: false } }, 8));
  assert.throws(() => planSearchInput({ ...handoff, time_window: { ...saturday, end: '13:00' } }, 8));
});
test('wishes are listed in plain words; silence lists nothing', () => {
  assert.deepEqual(wishLines({}), []);
  assert.deepEqual(wishLines({ mobility: null, accessible: null, time_window: null }), []);
  assert.deepEqual(wishLines({ mobility: { fairness: 50, carbon: 30, avoid_crowds: true }, accessible: true, time_window: saturday }),
    ['Ne zaman: Cumartesi 9 Ocak, 13:00–18:00', 'Herkese adil yol süresi: Çok önemli, düşük karbon: Önemli', 'Kalabalık saatlerden kaçınılır', 'Basamaksız erişim gerekli']);
  assert.deepEqual(wishLines({ accessible: false, time_window: { ...saturday, start: '16:00', end: '16:15' } }), ['Ne zaman: Cumartesi 9 Ocak, 16:00', 'Basamaksız erişim gerekmiyor']);
});
test('a step-free way is told once, also when it is a condition', () => {
  const conditions = { budget_limit: null, excluded_categories: [], required_features: ['accessible' as const] };
  assert.deepEqual(planLines({ accessible: true, conditions }), ["Basamaksız erişim: Google'da doğrulanmış girişi olan mekânlar gösterilir."]);
  assert.deepEqual(planLines({ accessible: true }), ['Basamaksız erişim gerekli']);
  assert.deepEqual(planLines({}), []);
});
test('the form\'s own settings are sent as context but not mistaken for the plan\'s wishes', () => {
  const sent = briefWithForm(emptyBrief, form);
  assert.deepEqual(sent.mobility, form.preferences.mobility);
  const silent = onlyMentioned({ ...sent, city: 'İzmir', time_window: { step_minutes: 30, end: '18:00', start: '13:00', date: '2027-01-09' } }, emptyBrief, sent);
  assert.equal(silent.mobility, undefined);
  assert.equal(silent.accessible, undefined);
  assert.equal(silent.time_window, undefined);
  assert.equal(silent.city, 'İzmir');
  assert.equal(onlyMentioned({ ...sent, accessible: false }, emptyBrief, sent).accessible, false);
  const plain = briefWithForm(emptyBrief, { ...form, input: { ...form.input, accessible: undefined, timeWindow: null } });
  assert.deepEqual([plain.accessible, plain.time_window], [false, null], 'settings that are off are sent as off');
  const greener = { fairness: 30, carbon: 50, avoid_crowds: true };
  assert.deepEqual(onlyMentioned({ ...sent, mobility: greener }, emptyBrief, sent).mobility, greener);
  const own = { ...emptyBrief, time_window: saturday };
  assert.deepEqual(onlyMentioned(briefWithForm(own, form), own, briefWithForm(own, form)).time_window, saturday, 'an earlier wish of the plan stays');
});
test('budget, surroundings and pace fit in the line of their closed row', () => {
  assert.equal(choiceLine({ ...emptyBrief, budget: 'low', environment: 'any', pace: 'relaxed' }), 'Ekonomik, Fark etmez, Sakin');
});

test('a plan needs a city and a group, each told at its own field', () => {
  assert.deepEqual(Object.keys(briefProblems(emptyBrief)), ['city', 'group_size']);
  assert.deepEqual(Object.keys(briefProblems({ ...emptyBrief, city: '  ', group_size: 3 })), ['city']);
  assert.deepEqual(briefProblems({ ...emptyBrief, city: 'İzmir', group_size: 3 }), {});
});
