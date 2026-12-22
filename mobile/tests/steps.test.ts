import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryIds, initialPreferences, makeParticipants, MAX_CATEGORIES } from '../src/domain';
import { everyday, findVenues, firstProblem, mainAction, stageIndex, stages, stepReady, steps, stepValue, venueChips, visit, type Step, type StepState } from '../src/steps';
import type { SearchInput } from '../src/types';

const now = Date.parse('2026-12-22T10:10:00+03:00');
const input = (patch: Partial<SearchInput> = {}): SearchInput => ({ city: 'Ankara', category: 'cafe', participants: makeParticipants(3).map(p => ({ ...p, value: '39.92,32.85' })), ...patch });
const state = (patch: Partial<StepState> = {}): StepState => ({ input: input(), preferences: initialPreferences, max: 8, room: null, results: null, outdated: false, ...patch });

test('going back visits every opened step once, the first one last', () => {
  let history: Step[] = ['place'];
  for (const step of ['people', 'priorities', 'people', 'results', 'people'] as Step[]) history = visit(history, step);
  assert.deepEqual(history, ['place', 'priorities', 'results', 'people']);
  assert.deepEqual(visit(['place'], 'place'), ['place']);
});

test('a step is ready when a search could use it', () => {
  assert.deepEqual(steps.map(({ id }) => stepReady(id, state())), [true, true, true, false]);
  assert.equal(stepReady('place', state({ input: input({ city: '  ' }) })), false);
  assert.equal(stepReady('people', state({ input: input({ participants: makeParticipants(3) }) })), false);
  assert.equal(stepReady('results', state({ results: 3 })), true);
  assert.equal(stepReady('results', state({ results: 3, outdated: true })), false);
  assert.equal(stepReady('results', state({ results: 0 })), false, 'nothing found is not a finished step');
  const quiet = { budget_limit: null, excluded_categories: [], required_features: ['quiet'] } as unknown as StepState['preferences']['conditions'];
  assert.equal(stepReady('priorities', state({ preferences: { ...initialPreferences, conditions: quiet } })), false, 'no place can meet it');
});
test('in a room the members count, not the typed fields', () => {
  const empty = input({ participants: makeParticipants(3) });
  assert.equal(stepReady('people', state({ input: empty, room: 2 })), true);
  assert.equal(stepReady('people', state({ room: 1 })), false);
  assert.equal(stepValue('people', state({ room: 1 })), '1 kişi');
});
test('the value of a step says what it holds', () => {
  assert.deepEqual(steps.map(({ id }) => stepValue(id, state({ results: 3 }))), ['Ankara · Kafe', '3 kişi', 'Dengeli', '3 öneri']);
  assert.equal(stepValue('place', state({ input: input({ city: '', categories: ['cafe', 'bowling', 'park'] }) })), 'Kafe +2');
  assert.equal(stepValue('priorities', state({ preferences: { ...initialPreferences, weights: { rating: 50, cost: 25, proximity: 25 } } })), 'Özel');
  assert.equal(stepValue('results', state()), '');
});

test('the first missing field is found in the order of the steps', () => {
  const people = makeParticipants(3), window = { date: '2026-12-21', start: '14:00', end: '19:00', step_minutes: 30 };
  const problem = (value: SearchInput, room = false) => { const found = firstProblem(value, 8, room, now); return found && [found.step, found.field]; };
  assert.equal(problem(input()), null);
  assert.deepEqual(problem(input({ city: ' ', participants: people, timeWindow: window })), ['place', 'city']);
  assert.deepEqual(problem(input({ participants: people, timeWindow: window })), ['place', 'time']);
  assert.deepEqual(problem(input({ participants: people })), ['people', 'place-0']);
  people[0]!.value = 'Kızılay'; people[1]!.label = '';
  assert.deepEqual(problem(input({ participants: people })), ['people', 'name-1']);
  assert.deepEqual(problem(input({ participants: people.slice(0, 1) })), ['people', 'people'], 'no single field is wrong');
  assert.equal(problem(input({ participants: people }), true), null, 'a room is checked with the list of the server');
  assert.deepEqual(problem(input({ city: '', participants: people }), true), ['place', 'city']);
  assert.match(firstProblem(input({ participants: people }), 8, false, now)!.message, /2\. kişinin adını/);
});

test('the main button always leads on and never searches twice for the same', () => {
  const nothing = { connected: true, results: false, outdated: false, changed: false }, found = { ...nothing, results: true };
  const all = (s: typeof nothing) => steps.map(({ id }) => mainAction(id, s));
  assert.deepEqual(all(nothing), ['next', 'search', 'search', 'search']);
  assert.deepEqual(all(found), ['show', 'show', 'show', null]);
  assert.deepEqual(all({ ...found, outdated: true }), ['search', 'search', 'search', 'search']);
  assert.deepEqual(all({ ...found, changed: true }), ['again', 'again', 'again', 'again']);
  assert.deepEqual(all({ ...nothing, connected: false }), ['next', 'connect', 'connect', 'connect']);
  assert.deepEqual(all({ ...found, connected: false }), ['show', 'show', 'show', null], 'results stay readable without a connection');
});
test('every stage of a search has its place on the progress line, in order', () => {
  const order = [stageIndex.parse, stageIndex.scenario, stageIndex.candidates, stageIndex.routes, stageIndex.recommend];
  assert.deepEqual(order, [...order].sort());
  assert.deepEqual([...new Set(order)], stages.map((_, i) => i));
});

test('venue types fill two lines at most; chosen ones come first', () => {
  const { shown, rest } = venueChips(['cafe'], 350);
  assert.equal(shown[0], 'cafe');
  assert.ok(shown.length >= 4 && rest === 0);
  assert.ok(shown.every(id => categoryIds.includes(id)) && new Set(shown).size === shown.length);
  assert.ok(venueChips(['cafe'], 280).shown.length < venueChips(['cafe'], 720).shown.length);
  assert.ok(venueChips(['cafe'], 350, 2).shown.length < shown.length, 'large letters leave room for fewer');
});
test('chosen types that do not fit are counted, never dropped in silence', () => {
  const chosen = [...categoryIds].sort((a, b) => b.length - a.length).slice(0, MAX_CATEGORIES);
  const { shown, rest } = venueChips(chosen, 280);
  assert.equal(shown[0], chosen[0]);
  assert.equal(shown.filter(id => chosen.includes(id)).length + rest, chosen.length);
});
test('types are found by name or group, with or without Turkish letters', () => {
  assert.equal(findVenues('').length, categoryIds.length);
  assert.deepEqual(findVenues(' CAY ').map(c => c.label), ['Çay evi ve çay bahçesi']);
  assert.deepEqual(findVenues('çay'), findVenues('cay'));
  assert.ok(findVenues('yeme icme').length > 3);
  assert.deepEqual(findVenues('uzay üssü'), []);
});
test('types are found by the everyday word too', () => {
  const ids: string[] = [...categoryIds];
  assert.deepEqual(Object.keys(everyday).filter(id => !ids.includes(id)), [], 'every word belongs to a type of the catalog');
  assert.deepEqual(['kahve', 'AVM', 'film', 'hali saha'].map(word => findVenues(word).map(c => c.id)), [['cafe'], ['shopping_mall'], ['cinema'], ['sports']]);
});
