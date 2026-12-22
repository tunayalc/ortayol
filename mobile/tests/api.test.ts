import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, createApi } from '../src/api';
import { initialPreferences, makeParticipants } from '../src/domain';

const response = (body: unknown, status = 200) => Response.json(body, { status });
const session = () => response({ access_token: 'test-only-token', expires_in: 7200, token_type: 'Bearer' });

test('native client uses memory-only bearer auth, never cookies', async () => {
  const calls: RequestInit[] = [];
  const api = createApi('https://api.test/api', async (_, init) => { calls.push(init!); return calls.length === 1 ? session() : response({}); });
  await api.connect(); await api.runtime();
  assert.equal(calls[1]!.credentials, 'omit');
  assert.equal(new Headers(calls[1]!.headers).get('Authorization'), 'Bearer test-only-token');
  assert.equal(new Headers(calls[1]!.headers).get('Cookie'), null);
  assert.equal(new Headers(calls[0]!.headers).get('Authorization'), null);
  api.forget(); await assert.rejects(api.runtime(), (e: ApiError) => e.status === 401);
});
test('session expiry is absolute and mutations are never automatically retried', async () => {
  let time = 0; let calls = 0;
  const api = createApi('https://api.test', async () => ++calls === 1 ? session() : response({ detail: 'Unavailable' }, 502), () => time);
  await api.connect();
  await assert.rejects(api.routes('scenario'));
  assert.equal(calls, 2);
  time = 7200001;
  await assert.rejects(api.routes('scenario'), (e: ApiError) => e.status === 401);
  assert.equal(calls, 2);
});
test('expired connect requires clearing the old scenario before a new identity', async () => {
  let time = 0; let calls = 0;
  const api = createApi('https://api.test', async () => { calls++; return session(); }, () => time);
  await api.connect(); time = 7200001;
  await assert.rejects(api.connect(), (e: ApiError) => e.status === 401);
  assert.equal(calls, 1); assert.equal(api.expiresAt(), 0);
  await api.connect(); assert.equal(calls, 2);
});
test('resolved coordinates sent to scenario; original link remains in form', async () => {
  let body: Record<string, any> = {};
  const api = createApi('https://api.test', async (url, init) => {
    if (String(url).endsWith('/mobile/session')) return session();
    if (String(url).endsWith('/runtime-config')) return response({ capabilities: { conditions_v1: true } });
    body = JSON.parse(String(init!.body)); return response({});
  });
  await api.connect(); await api.runtime();
  const people = makeParticipants(2); people[0]!.value = 'https://maps.app.goo.gl/example';
  await api.create({ city: 'Ankara', category: 'cafe', participants: people }, people.map(p => ({ ...p, lat: 39.92, lng: 32.85, error: null })));
  assert.equal(body.participant_locations[0].value, '39.92,32.85');
  assert.equal(body.session_only, true);
  assert.match(people[0]!.value, /^https/);
  await api.interpret('Fiyat önemli olsun.', people, initialPreferences);
  assert.equal('value' in body.participants[0], false);
  assert.equal('lat' in body.participants[0], false);
});
test('several venue types and each persons transport are sent to the scenario', async () => {
  let body: Record<string, any> = {};
  const api = createApi('https://api.test', async (url, init) => {
    if (String(url).endsWith('/mobile/session')) return session();
    body = JSON.parse(String(init!.body)); return response({});
  });
  await api.connect();
  const people = makeParticipants(2); people[0]!.travel_mode = 'transit';
  await api.create({ city: 'Ankara', category: 'paintball', categories: ['paintball', 'bowling'], travelMode: 'walking', participants: people },
    people.map(p => ({ ...p, lat: 39.92, lng: 32.85, error: null })));
  assert.deepEqual(body.categories, ['paintball', 'bowling']);
  assert.equal(body.category, 'paintball');
  assert.equal(body.travel_mode, 'walking');
  assert.deepEqual(body.participant_locations.map((p: any) => p.travel_mode), ['transit', null]);
});
test('HTTP rejected except explicit loopback development, token invalidated on 401', async () => {
  assert.throws(() => createApi('http://api.example.com'));
  assert.throws(() => createApi('https://user:password@api.test'));
  assert.throws(() => createApi('http://192.0.2.1', fetch, Date.now, true));
  createApi('http://127.0.0.1:8013', fetch, Date.now, true);
  let n = 0;
  const api = createApi('https://api.test', async () => ++n === 1 ? session() : response({}, 401));
  await api.connect(); await assert.rejects(api.runtime());
  assert.equal(api.expiresAt(), 0);
});
test('bootstrap is single-flight and does not send to third-party redirects', async () => {
  let n = 0;
  const api = createApi('https://api.test', async (_, init) => { n++; assert.equal(init?.redirect, 'error'); return session(); });
  const first = api.connect(); const second = api.connect();
  await first; await second;
  assert.equal(n, 1);
});
test('a session in use is renewed shortly before it ends and keeps its identity', async () => {
  let time = 0; const headers: Array<string | null> = [];
  const api = createApi('https://api.test', async (_, init) => { headers.push(new Headers(init!.headers).get('Authorization')); return response({ access_token: `token-${headers.length}`, expires_in: 7200, token_type: 'Bearer' }); }, () => time);
  await api.renew(); assert.equal(headers.length, 0);          // nothing to renew yet
  await api.connect(); await api.renew(); assert.equal(headers.length, 1);
  time = 91 * 60_000; await api.renew();
  assert.deepEqual(headers, [null, 'Bearer token-1']);
  assert.equal(api.expiresAt(), time + 7_200_000);
  time = api.expiresAt(); await api.renew(); assert.equal(headers.length, 2);  // too late: a new session is needed
  await assert.rejects(api.connect(), (e: ApiError) => e.status === 401);
  await api.connect(); assert.equal(headers[2], null);
});
test('a server that cannot renew is asked once and the token stays usable', async () => {
  let time = 0, calls = 0;
  const api = createApi('https://api.test', async (url, init) => {
    calls++;
    if (String(url).endsWith('/mobile/session')) return new Headers(init!.headers).has('Authorization') ? response({ detail: 'Bad request' }, 400) : session();
    return response({});
  }, () => time);
  await api.connect(); time = 100 * 60_000;
  await api.renew(); await api.renew(); assert.equal(calls, 2);
  await api.runtime(); assert.equal(api.expiresAt(), 7_200_000);
});
test('optional fields go only to a server that supports them', async () => {
  const people = makeParticipants(2), window = { date: '2026-12-26', start: '14:00', end: '19:00', step_minutes: 30 };
  for (const supported of [true, false]) {
    let body: Record<string, any> = {}, path = '';
    const api = createApi('https://api.test', async (url, init) => {
      if (String(url).endsWith('/mobile/session')) return session();
      if (String(url).endsWith('/runtime-config')) return response({ capabilities: { conditions_v1: true, time_window_rerank_v1: supported, wishes_v1: supported } });
      path = new URL(String(url)).pathname; body = JSON.parse(String(init!.body)); return response({});
    });
    await api.connect(); await api.runtime();
    await api.routes('s'); assert.equal(body.provider, 'auto');
    await api.recommend('s', people, initialPreferences, window);
    assert.deepEqual(body.time_window, supported ? window : undefined);
    assert.equal(body.mobility.fairness, 30); assert.match(body.notice, /^\d{4}-\d{2}-\d{2}/);
    await api.recommend('s', people, initialPreferences); assert.equal('time_window' in body, false);
    await api.interpret('Cumartesi buluşalım.', people, initialPreferences, { accessible: true, timeWindow: window });
    assert.deepEqual([body.accessible, body.time_window, body.mobility], supported ? [true, window, initialPreferences.mobility] : [undefined, undefined, undefined]);
    await api.decide('p1', 's'); assert.equal(path, '/groups/decide'); assert.deepEqual(body, { candidate_id: 'p1', scenario_id: 's' });
    await api.decide(null); assert.deepEqual(body, { candidate_id: null });
  }
});
