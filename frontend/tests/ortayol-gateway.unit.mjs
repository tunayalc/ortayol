import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import gateway, { createGateway } from '../api/ortayol-gateway.js'

const ORTAYOL_WEB = 'https://ortayol-web.vercel.app'
const ORACLE = 'https://api.ortayol.web.tr'
const SCENARIO = '/scenarios/affea414-ff85-43be-8b71-26d2ac205c35'

test('every deployment domain is accepted and other projects are not', async () => {
  for (const host of ['ortayol.web.tr', 'www.ortayol.web.tr', 'ortayol.vercel.app', 'ortayol-web.vercel.app']) {
    const response = await gateway.fetch(new Request(`https://${host}/api/ortayol-gateway?path=/unsupported`))
    assert.equal(response.status, 404)
  }
  for (const origin of ['https://unrelated.vercel.app', 'https://ortayol.web.tr.example.com', 'http://ortayol.web.tr']) {
    const other = await gateway.fetch(new Request(`${origin}/api/ortayol-gateway?path=/health`))
    assert.equal(other.status, 403)
  }
})

test('custom domains preserve same-origin CSRF protection for mutations', async () => {
  for (const origin of ['https://ortayol.web.tr', 'https://www.ortayol.web.tr']) {
    const response = await gateway.fetch(new Request(`${origin}/api/ortayol-gateway?path=/scenarios`, {
      method: 'POST', headers: { origin: 'https://unrelated.example', 'x-ortayol-csrf': 'token' },
    }))
    assert.equal(response.status, 403)
  }
})

function request(path, init) {
  return new Request(`${ORTAYOL_WEB}/api/ortayol-gateway?path=${encodeURIComponent(path)}`, init)
}

test('runtime config keeps only the host-only session cookie and is not cached', async () => {
  const session = 'ortayol_session=signed.value; Secure; HttpOnly; Path=/; SameSite=Lax'
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async (url, options) => {
    assert.equal(url, `${ORACLE}/api/runtime-config`)
    assert.equal(options.method, 'GET')
    return Response.json({ csrf_token: 'token' }, { headers: [
      ['set-cookie', session],
      ['set-cookie', 'other=value; Path=/'],
      ['set-cookie', 'ortayol_session=wrong; Domain=example.com'],
      ['cache-control', 'public, max-age=300'],
    ] })
  } })
  const response = await gateway(request('/runtime-config'))
  assert.equal(response.status, 200)
  assert.deepEqual(response.headers.getSetCookie(), [session])
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { csrf_token: 'token' })
})

test('validated mutations preserve session and CSRF without forwarding unrelated headers', async () => {
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async (url, { method, headers, body, redirect }) => {
    assert.equal(url, `${ORACLE}/api${method === 'DELETE' ? SCENARIO : '/scenarios'}`)
    assert.equal(headers.get('origin'), ORACLE)
    assert.equal(headers.get('x-ortayol-csrf'), 'token')
    assert.equal(headers.get('cookie'), 'ortayol_session=signed.value')
    assert.equal(headers.get('authorization'), null)
    assert.equal(headers.get('x-forwarded-for'), null)
    assert.equal(redirect, 'error')
    if (method === 'DELETE') return new Response(null, { status: 204 })
    assert.equal(body.toString(), '{"group_size":3}')
    return Response.json({}, { status: 201 })
  } })
  const headers = {
    origin: ORTAYOL_WEB, 'x-ortayol-csrf': 'token', 'content-type': 'application/json',
    cookie: 'other=private; ortayol_session=signed.value', authorization: 'Bearer private',
    'x-forwarded-for': '192.0.2.1',
  }
  assert.equal((await gateway(request('/scenarios', { method: 'POST', headers, body: '{"group_size":3}' }))).status, 201)
  const removed = await gateway(request(SCENARIO, { method: 'DELETE', headers }))
  assert.equal(removed.status, 204)
  assert.equal(await removed.text(), '')
})

test('invalid origins, paths, CSRF and oversized bodies do not reach Oracle', async () => {
  let requests = 0
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async () => { requests += 1 } })
  const jsonHeaders = { origin: ORTAYOL_WEB, 'x-ortayol-csrf': 'token', 'content-type': 'application/json' }
  assert.equal((await gateway(new Request('https://example.com/api/ortayol-gateway?path=/health'))).status, 403)
  assert.equal((await gateway(request('/scenarios/../health'))).status, 404)
  assert.equal((await gateway(new Request(`${ORTAYOL_WEB}/api/ortayol-gateway?path=/health&path=/readyz`))).status, 404)
  assert.equal((await gateway(request('/routes/matrix'))).status, 404)
  assert.equal((await gateway(request('/scenarios', { method: 'POST', headers: { ...jsonHeaders, origin: 'https://example.com' } }))).status, 403)
  assert.equal((await gateway(request('/scenarios', { method: 'POST', headers: { origin: ORTAYOL_WEB } }))).status, 403)
  assert.equal((await gateway(request('/scenarios', { method: 'POST', headers: { ...jsonHeaders, 'content-type': 'text/plain' } }))).status, 415)
  assert.equal((await gateway(request('/scenarios', { method: 'POST', headers: jsonHeaders, body: 'x'.repeat(65537) }))).status, 413)
  assert.equal(requests, 0)
})

test('upstream limits are preserved and connection details are not exposed', async () => {
  const limited = createGateway({ origins: [ORTAYOL_WEB], send: async () =>
    Response.json({ detail: 'Kota doldu.' }, { status: 429, headers: { 'retry-after': '60' } }),
  })
  const response = await limited(request('/runtime-config'))
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), '60')
  assert.deepEqual(await response.json(), { detail: 'Kota doldu.' })

  const offline = createGateway({ origins: [ORTAYOL_WEB], send: async () => { throw new Error('internal details') } })
  const failure = await offline(request('/health'))
  assert.equal(failure.status, 502)
  assert.doesNotMatch(await failure.text(), /internal details/)
})

test('independent planner routes use the same session and CSRF protection', async () => {
  const sent = []
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async (url) => { sent.push(url); return Response.json({}) } })
  for (const path of ['/plans/interpret', '/plans/recommend']) {
    assert.equal((await gateway(request(path, { method: 'POST', headers: { origin: ORTAYOL_WEB } }))).status, 403)
    assert.equal((await gateway(request(path, { method: 'POST', headers: { origin: ORTAYOL_WEB, 'x-ortayol-csrf': 'token', 'content-type': 'application/json' }, body: '{}' }))).status, 200)
  }
  assert.deepEqual(sent, [`${ORACLE}/api/plans/interpret`, `${ORACLE}/api/plans/recommend`])
})

test('every path the web client calls passes with its own method, and nothing else does', async () => {
  const sent = []
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async (url, { method }) => { sent.push(`${method} ${url.slice(`${ORACLE}/api`.length)}`); return Response.json({}) } })
  const headers = { origin: ORTAYOL_WEB, 'x-ortayol-csrf': 'token', 'content-type': 'application/json' }
  const call = async (method, path) => (await gateway(request(path, { method, headers, body: method === 'POST' ? '{}' : undefined }))).status

  // Read from the client itself, so a new call there cannot be forgotten here.
  const source = await readFile(new URL('../src/api.js', import.meta.url), 'utf8')
  const used = [...source.matchAll(/request\(\s*([`'])(\/.+?)\1\s*(?:,\s*\{\s*method:\s*'([A-Z]+)')?/g)].map(([, , path, method]) => [method || 'GET', path
    .replace('/scenarios/${encodeURIComponent(id)}', SCENARIO).replace('${Number(days)}', '90').replace('${encodeURIComponent(city)}', 'izmir')])
  assert.ok(used.length >= 28, `only ${used.length} calls found`)
  for (const [method, path] of used) assert.equal(await call(method, path), 200, `${method} ${path}`)
  assert.deepEqual(sent, used.map(([method, path]) => `${method} ${path}`))
  assert.ok(sent.includes('POST /groups/decide') && sent.includes('GET /city/access?city=izmir') && sent.includes('DELETE /groups/mine'))

  sent.length = 0
  for (const [method, path] of [
    ['GET', '/groups'], ['DELETE', '/groups'], ['POST', '/groups/mine'], ['GET', '/groups/guest'], ['GET', '/groups/locations'], ['POST', '/groups/unknown'], ['DELETE', '/groups/save'],
    ['POST', '/groups/../scenarios'], ['GET', '/groups/mine?x=1'], ['GET', '/city/demand'], ['POST', '/city/demand?days=30'], ['GET', '/city/demand?days=30&x=1'], ['GET', '/city/demand?days=abc'],
    ['GET', '/city/access'], ['GET', '/city/access?city=../health'], ['GET', '/city/access?city=izmir&city=konya'], ['GET', '/locations/search'],
    ['POST', '/mobile/session'], ['POST', '/mobile/feedback'], ['GET', '/docs'], ['GET', '/openapi.json'],
  ]) assert.equal(await call(method, path), 404, `${method} ${path}`)
  assert.deepEqual(sent, [])
})

test('room changes need the same origin and CSRF token as every other change', async () => {
  const gateway = createGateway({ origins: [ORTAYOL_WEB], send: async () => { throw new Error('must not be sent') } })
  assert.equal((await gateway(request('/groups/mine', { method: 'DELETE', headers: { origin: ORTAYOL_WEB } }))).status, 403)
  assert.equal((await gateway(request('/groups/decide', { method: 'POST', headers: { origin: 'https://example.com', 'x-ortayol-csrf': 'token', 'content-type': 'application/json' }, body: '{}' }))).status, 403)
})
