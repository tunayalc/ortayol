import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, type MobileApi } from '../src/api';
import { initialPreferences, makeParticipants } from '../src/domain';
import { SearchSession } from '../src/search';
import type { Candidate, RuntimeConfig, SearchInput } from '../src/types';

const config = { max_participants: 8, max_candidates: 3, max_k: 3, google_available: true } as RuntimeConfig;
const input = (): SearchInput => ({ city: 'Ankara', category: 'cafe', participants: makeParticipants(2).map(p => ({ ...p, value: '39.92,32.85' })) });
function fixture() {
  const calls = { parse: 0, create: 0, candidates: 0, routes: 0, recommend: 0, delete: 0 };
  const candidates = [{ id: 'p1', provider: 'google' }] as Candidate[];
  const api = {
    parse: async () => { calls.parse++; return input().participants.map(p => ({ ...p, lat: 39.92, lng: 32.85, error: null })); },
    create: async () => { calls.create++; return { id: 'scenario', users: [{ id: 'user-1' }, { id: 'user-2' }] }; },
    candidates: async () => { calls.candidates++; return candidates; },
    routes: async () => { calls.routes++; return ['user-1', 'user-2'].map(user_id => ({ user_id, candidate_id: 'p1', duration_seconds: 10, distance_meters: 100, provider: 'google' })); },
    recommend: async () => { calls.recommend++; return { recommendations: [] }; },
    deleteScenario: async () => { calls.delete++; },
  } as unknown as MobileApi;
  return { api, calls, session: new SearchSession(api) };
}
test('validation reused; profile/person/filter changes only recalculate', async () => {
  const { calls, session } = fixture(); const value = input();
  await session.validate(value, 8);
  await session.run(value, initialPreferences, config, () => {});
  value.participants[0]!.delta_weight = 2;
  await session.run(value, { ...initialPreferences, weights: { rating: 20, cost: 60, proximity: 20 }, minRating: 4 }, config, () => {});
  assert.deepEqual(calls, { parse: 1, create: 1, candidates: 1, routes: 1, recommend: 2, delete: 0 });
});
test('route interruption resumes same scenario and never ranks partial routes', async () => {
  const { api, calls, session } = fixture(); const real = api.routes;
  api.routes = async () => { calls.routes++; throw new Error('interrupted'); };
  await assert.rejects(session.run(input(), initialPreferences, config, () => {}));
  assert.equal(calls.recommend, 0); assert.equal(session.scenario?.id, 'scenario');
  api.routes = real;
  await session.run(input(), initialPreferences, config, () => {});
  assert.equal(calls.create, 1); assert.equal(calls.candidates, 1); assert.equal(calls.routes, 2);
});
test('quota and invalid weights fail before any paid operation', async () => {
  const { calls, session } = fixture();
  await assert.rejects(session.run(input(), initialPreferences, { ...config, google_available: false }, () => {}));
  await assert.rejects(session.run(input(), { ...initialPreferences, weights: { rating: 0, cost: 0, proximity: 0 } }, config, () => {}));
  assert.equal(Object.values(calls).reduce((a, b) => a + b), 0);
});

test('invalid budget or unsupported condition contract fails before paid work', async () => {
  const { calls, session } = fixture();
  const conditions = { budget_limit: { amount: 2000, scope: 'group' as const, currency: 'TRY' as const }, excluded_categories: [], required_features: [] };
  await assert.rejects(session.run(input(), { ...initialPreferences, conditions }, config, () => {}), /kesin koşulları/);
  await assert.rejects(session.run(input(), { ...initialPreferences, conditions: { ...conditions, budget_limit: { ...conditions.budget_limit, amount: NaN } } }, { ...config, capabilities: { conditions_v1: true } }, () => {}), /Bütçe/);
  assert.equal(Object.values(calls).reduce((a, b) => a + b), 0);
});
test('changing coordinates requires explicit deletion and does not leak previous results', async () => {
  const { calls, session } = fixture();
  await session.run(input(), initialPreferences, config, () => {});
  const changed = input(); changed.participants[0]!.value = '40,33';
  await assert.rejects(session.run(changed, initialPreferences, config, () => {}), /Düzenle ve yeniden ara/);
  await session.clear(); assert.equal(calls.delete, 1); assert.equal(session.scenario, null);
});
test('expired or offline deletion is never silently reported as success', async () => {
  const { api, session } = fixture();
  await session.run(input(), initialPreferences, config, () => {});
  api.deleteScenario = async () => { throw new Error('offline'); };
  await assert.rejects(session.clear()); assert.ok(session.scenario);
});
test('no route for a chosen transport clears the search instead of re-billing the same pair', async () => {
  const { api, calls, session } = fixture();
  api.routes = async () => { calls.routes++; throw new ApiError('Kişi 1 için toplu taşıma rotası bulunamadı.', 422); };
  await assert.rejects(session.run(input(), initialPreferences, config, () => {}), /toplu taşıma rotası bulunamadı.*silindi/);
  assert.equal(calls.delete, 1);
  assert.equal(session.scenario, null);
  assert.equal(calls.recommend, 0);
});

const rerank = { ...config, capabilities: { time_window_rerank_v1: true } } as RuntimeConfig;
const window = { date: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10), start: '14:00', end: '19:00', step_minutes: 30 };
test('timetable rows, alone or mixed with Google rows, are ranked; other sources are not', async () => {
  const rows = (...providers: string[]) => providers.map((provider, i) => ({ user_id: `user-${i + 1}`, candidate_id: 'p1', duration_seconds: 10, distance_meters: 100, provider }));
  for (const [providers, ranked] of [[['gtfs', 'gtfs'], 1], [['google', 'gtfs'], 1], [['gtfs', 'synthetic'], 0]] as const) {
    const { api, calls, session } = fixture();
    api.routes = async () => rows(...providers);
    const run = session.run({ ...input(), timeWindow: window }, initialPreferences, rerank, () => {});
    await (ranked ? run : assert.rejects(run, /Bazı rotalar tamamlanamadı/));
    assert.equal(calls.recommend, ranked);
  }
});
test('another hour ranks the same places again and is sent once; switching the window off needs a new search', async () => {
  const { api, calls, session } = fixture();
  const sent: unknown[] = [];
  const real = api.recommend;
  api.recommend = async (...args) => { sent.push(args[3]); return real(...args); };
  await session.run({ ...input(), timeWindow: window }, initialPreferences, rerank, () => {});
  const later = { ...window, start: '16:00' };
  await session.rank({ ...input(), timeWindow: later }, initialPreferences);
  await session.rank({ ...input(), timeWindow: later }, { ...initialPreferences, minRating: 4 });
  assert.deepEqual(sent, [null, later, null]);
  assert.deepEqual([calls.create, calls.candidates, calls.routes], [1, 1, 1]);
  await assert.rejects(session.run({ ...input(), timeWindow: null }, initialPreferences, rerank, () => {}), /yeniden ara/);
  await assert.rejects(session.run({ ...input(), timeWindow: window }, initialPreferences, config, () => {}), /yeniden ara/);
});
test('a window that is too wide or over fails before any request', async () => {
  const { calls, session } = fixture();
  for (const timeWindow of [{ ...window, end: '23:30' }, { ...window, date: '2020-01-04' }]) await assert.rejects(session.run({ ...input(), timeWindow }, initialPreferences, config, () => {}));
  assert.equal(Object.values(calls).reduce((a, b) => a + b), 0);
});
test('a search without any place opens the fields again and names step-free access', async () => {
  const { api, calls, session } = fixture();
  api.candidates = async () => [];
  await assert.rejects(session.run({ ...input(), accessible: true }, initialPreferences, config, () => {}), /basamaksız girişi doğrulanmış/);
  assert.equal(session.scenario, null); assert.equal(calls.delete, 1);
});
test('a search the server has already deleted is dropped instead of failing forever', async () => {
  const { api, session } = fixture();
  await session.run(input(), initialPreferences, config, () => {});
  api.recommend = async () => { throw new ApiError('Senaryo bulunamadı.', 404); };
  await assert.rejects(session.rank(input(), initialPreferences), /yeniden arayabilirsiniz/);
  assert.equal(session.scenario, null);
});
test('a late answer about a deleted search leaves the newer search alone', async () => {
  const { api, session } = fixture();
  await session.run(input(), initialPreferences, config, () => {});
  let fail: (cause: Error) => void = () => {};
  const real = api.recommend;
  api.recommend = () => new Promise((_, reject) => { fail = reject; });
  const late = session.rank(input(), { ...initialPreferences, k: 2 });
  await session.clear();
  api.recommend = real;
  await session.run(input(), initialPreferences, config, () => {});
  fail(new ApiError('Senaryo bulunamadı.', 404));
  await assert.rejects(late, /yeniden arayabilirsiniz/);
  assert.equal(session.scenario?.id, 'scenario'); assert.equal(session.routesReady, true);
});
test('whether a new search is possible is known before the old results are given up', () => {
  const { session } = fixture();
  assert.doesNotThrow(() => session.assertPossible(input(), config));
  assert.throws(() => session.assertPossible(input(), { ...config, google_available: false, google_unavailable_reason: 'Günlük sınır doldu.' }), /Günlük sınır doldu/);
  assert.throws(() => session.assertPossible({ ...input(), timeWindow: { date: '2020-01-01', start: '10:00', end: '12:00', step_minutes: 30 } }, config), /gün geçti/);
});
test('places marked as wrong are forgotten when the next search starts', async () => {
  const { api, session } = fixture(); const value = input();
  const parse = api.parse;
  api.parse = async () => value.participants.map(p => ({ ...p, lat: null, lng: null, error: 'Bulunamadı.' }));
  await assert.rejects(session.run(value, initialPreferences, config, () => {}));
  assert.equal(session.lastParsed.filter(p => p.error).length, 2);
  api.parse = async () => { throw new Error('no connection'); };
  await assert.rejects(session.run(value, initialPreferences, config, () => {}));
  assert.deepEqual(session.lastParsed, []);
  api.parse = parse;
  await session.run(value, initialPreferences, config, () => {});
});
