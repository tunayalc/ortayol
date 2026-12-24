import { test, expect, acceptConsent, criteria, find, openMore, openPeopleOptions, openPlace, openStep, openWish, stepOf, unfold } from './helpers.js'

const runtime = { production: true, csrf_token: '', max_participants: 8, max_candidates: 3, max_k: 3, session_ttl_seconds: 7200, google_available: true, google_remaining_requests: 33, capabilities: { conditions_v1: true, plan_context_v1: true } }

async function previewPreference(page) {
  await page.route('**/api/preferences/interpret', (route) => route.fulfill({ json: {
    criterion_weights: { rating: 34, cost: 70, proximity: 33 },
    participant_proximity_weights: { 'user-1': 2, 'user-2': 1, 'user-3': 1 },
    min_rating: null, max_duration_minutes: null, explanation: 'Kurgusal test önerisi.', warnings: [], source: 'ollama', model: 'llama3:8b',
  } }))
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Fiyat önemli; Kişi 1 iki kat önemli olsun.')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByText('Önerilen değerler', { exact: true })).toBeVisible()
}

async function enterLocations(page) {
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const fields = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  for (const [index, coordinate] of ['39.92,32.85', '39.93,32.86', '39.94,32.87'].entries()) {
    await fields.nth(index).fill(coordinate)
  }
}

test.beforeEach(async ({ page }) => {
  await acceptConsent(page)
  await page.route('**/api/runtime-config', (route) => route.fulfill({ json: runtime }))
  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', google_configured: false, ai_provider: 'ollama', ai_model: 'llama3:8b', ai_ready: true, ai_status: 'ready' } }))
  await page.goto('/')
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeEnabled()
})

test('form, kişi sayısı ve kişi ağırlıkları', async ({ page }) => {
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  await page.getByRole('button', { name: 'Kişi sayısı: artır' }).click()
  await expect(page.getByLabel('Yer adı, link veya koordinat', { exact: true })).toHaveCount(4)
  await openPeopleOptions(page)
  await expect(page.getByLabel('Katılımcı 4 ağırlığı')).toHaveValue('1')
  await page.getByLabel('Katılımcı 1 ağırlığı').selectOption('2')
  await expect(page.getByLabel('Katılımcı 1 ağırlığı')).toHaveValue('2')
  await openMore(page)
  // The server allows three suggestions at most here, so the button has nowhere to go.
  const more = page.getByRole('button', { name: 'Öneri sayısı: artır' })
  await expect(more).toHaveAttribute('aria-disabled', 'true')
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('group', { name: 'Öneri sayısı' }).getByRole('status')).toHaveText('3')
})

test('ana form klavye odağını şehirden mekân türüne taşır', async ({ page }) => {
  await openStep(page, 'Yer ve saat')
  const types = page.getByRole('group', { name: 'Mekân türü' })
  await page.getByLabel('Şehir', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(types.getByRole('button', { name: 'Tüm türler' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(types.getByRole('button', { name: 'Kafe', exact: true, pressed: true })).toBeFocused()
})

test('hatalı bağlantı öneri akışını durdurur', async ({ page }) => {
  let scenarios = 0
  page.on('request', (request) => { if (request.url().endsWith('/api/scenarios')) scenarios++ })
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  for (const input of await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).all()) await input.fill('invalid-location')
  await find(page)
  await expect(page.locator('.participant-row .field-problem')).toHaveCount(3)
  // The first field to correct has the focus and says what is wrong with it.
  const first = page.getByLabel('Yer adı, link veya koordinat', { exact: true }).first()
  await expect(first).toBeFocused()
  await expect(first).toHaveAccessibleDescription(/.+/)
  expect(scenarios).toBe(0)
  await expect(page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: /^Kişiler/ })).toHaveAccessibleName(/^Kişiler, 0 kişinin yeri belli/)
  // A corrected row loses its remark; the other rows keep theirs until they are corrected too.
  await first.fill('39.92,32.85')
  await expect(page.locator('.participant-row .field-problem')).toHaveCount(2)
  await find(page)
  await expect(page.getByLabel('Yer adı, link veya koordinat', { exact: true }).nth(1)).toBeFocused()
  await expect(page.locator('.participant-row .field-problem')).toHaveCount(2)
  expect(scenarios).toBe(0)
})

test('öneriler, profiller, filtre ve boş sonuç', async ({ page }, testInfo) => {
  let routes = 0
  page.on('request', (request) => { if (request.url().endsWith('/api/routes/matrix')) routes++ })
  const recommendation = page.waitForResponse(response =>
    response.url().endsWith('/api/recommendations') && response.request().method() === 'POST')
  await find(page)
  expect((await recommendation).status()).toBe(200)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await openStep(page, 'Öncelikler')
  await page.getByRole('button', { name: /Puan öncelikli/ }).click()
  await expect(page.locator('.profile-control .active')).toContainText('Puan öncelikli')
  // The profile sorts the same places again by itself; the button only leads to them.
  await page.getByRole('button', { name: 'Önerileri gör' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toHaveCount(0)
  expect(routes).toBe(1)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value }, theme)
    await page.locator('#results-step').screenshot({ path: testInfo.outputPath(`results-${theme}.png`) })
  }
  await openMore(page)
  await page.getByLabel('En az puan', { exact: true }).fill('5')
  await page.getByRole('button', { name: 'Sonuçları güncelle', exact: true }).click()
  await expect(page.getByText('Uygun mekân bulunamadı', { exact: true })).toBeVisible()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
})

test('bilinmeyen fiyat nötr gösterilir', async ({ page }) => {
  await page.route('**/api/recommendations', async (route) => {
    const response = await route.fetch()
    const result = await response.json()
    for (const item of result.recommendations) {
      item.candidate.price_level = null
      item.candidate.manual_cost = null
      item.cost_source = 'unknown'
      item.cost_norm = 0.5
    }
    await route.fulfill({ json: result })
  })
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.locator('.recommendation-card').first()).toContainText('Fiyat bilinmiyor')
})

test('model önerisi onay verilmeden değerleri değiştirmez', async ({ page }) => {
  await page.route('**/api/preferences/interpret', (route) => route.fulfill({ json: {
    criterion_weights: { rating: 34, cost: 70, proximity: 33 },
    participant_proximity_weights: { 'user-1': 2, 'user-2': 1, 'user-3': 1 },
    min_rating: 4, max_duration_minutes: null, explanation: 'Kurgusal test önerisi.', warnings: [], source: 'ollama', model: 'llama3:8b',
  } }))
  const sliders = criteria(page)
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Fiyat önemli; Kişi 1 iki kat önemli olsun.')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByText('Önerilen değerler', { exact: true })).toBeVisible()
  await expect(sliders.nth(1)).toHaveValue('33')
  await expect(page.getByLabel('Katılımcı 1 ağırlığı')).toHaveValue('1')
  // The pressed button goes away with the proposal; the keyboard goes on from the row it stood in.
  await page.getByRole('button', { name: 'Vazgeç', exact: true }).click()
  await expect(page.locator('#wish')).toBeFocused()
  await expect(sliders.nth(1)).toHaveValue('33')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await page.getByRole('button', { name: 'Değerleri uygula' }).click()
  await expect(page.locator('#wish')).toBeFocused()
  await expect(sliders.nth(1)).toHaveValue('70')
  await expect(page.getByLabel('Katılımcı 1 ağırlığı')).toHaveValue('2')
})

test('onaylanan tercih kişi konumlarıyla arama başlatır; konumlar modele gönderilmez', async ({ page }) => {
  await enterLocations(page)
  const requests = []
  page.on('request', (request) => {
    if (request.method() === 'POST') requests.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() })
  })
  await previewPreference(page)
  expect(requests.filter((request) => request.path === '/api/scenarios')).toHaveLength(0)
  const prompt = requests.find((request) => request.path === '/api/preferences/interpret').body
  expect(JSON.stringify(prompt)).not.toContain('39.92')
  expect(prompt.participants[0]).not.toHaveProperty('value')
  await page.getByRole('button', { name: 'Uygula ve mekânları bul', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeFocused()
  const scenario = requests.find((request) => request.path === '/api/scenarios').body
  expect(scenario.session_only).toBe(true)
  expect(scenario.participant_locations[0].value).toBe('39.92,32.85')
  expect(scenario.participant_locations[0].delta_weight).toBe(2)
  const recommendation = requests.find((request) => request.path === '/api/recommendations').body
  expect(recommendation.criterion_weights.cost).toBe(70)
  expect(recommendation.participant_proximity_weights['user-1']).toBe(2)
})

test('tercih güncellemesi mevcut rotaları kullanır', async ({ page }) => {
  let routes = 0
  let candidates = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/routes/matrix')) routes++
    if (request.url().endsWith('/api/candidates/search')) candidates++
  })
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await previewPreference(page)
  await expect(page.getByText(/Mevcut rotalar kullanılır/)).toBeVisible()
  await page.getByRole('button', { name: 'Uygula ve mekânları bul', exact: true }).click()
  // The places, sorted by the new values, open by themselves.
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  await expect(criteria(page).nth(1)).toHaveValue('70')
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toHaveCount(0)
  expect(routes).toBe(1)
  expect(candidates).toBe(1)
})

test('değişen kişi konumu eski rotalarla sıralanmaz', async ({ page }) => {
  await enterLocations(page)
  let routes = 0
  page.on('request', (request) => { if (request.url().endsWith('/api/routes/matrix')) routes++ })
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await openStep(page, 'Kişiler')
  await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).nth(0).fill('39.95,32.88')
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  // Nothing is left to sort again: only a new search is offered.
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeEnabled()
  await previewPreference(page)
  await page.getByRole('button', { name: 'Uygula ve mekânları bul', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(routes).toBe(2)
})

test('kota kapalıyken model yeni Google araması başlatamaz; manuel onay korunur', async ({ page }) => {
  await page.route('**/api/runtime-config', (route) => route.fulfill({ json: { ...runtime, google_available: false } }))
  await page.reload()
  let scenarios = 0
  page.on('request', (request) => { if (request.url().endsWith('/api/scenarios')) scenarios++ })
  await previewPreference(page)
  await expect(page.getByRole('button', { name: 'Uygula ve mekânları bul', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Değerleri uygula', exact: true }).click()
  await expect(criteria(page).nth(1)).toHaveValue('70')
  expect(scenarios).toBe(0)
})

test('yerel Google anahtarı varken kapalı çağrılar model tarafından açılmaz', async ({ page }) => {
  await page.route('**/api/runtime-config', (route) => route.fulfill({ json: { ...runtime, production: false, google_available: false, google_unavailable_reason: 'Google çağrıları kapalı.' } }))
  await page.route('**/api/health', (route) => route.fulfill({ json: { google_configured: true, ai_provider: 'ollama', ai_model: 'llama3:8b', ai_ready: true, ai_status: 'ready' } }))
  await page.reload()
  await previewPreference(page)
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Uygula ve mekânları bul', exact: true })).toBeDisabled()
  await expect(page.getByText('Google çağrıları kapalı.', { exact: true })).toBeVisible()
})

test('onaylı prompt ekranı açık ve koyu temada taşmaz', async ({ page }, testInfo) => {
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.getByRole('button', { name: /temaya geç/ }).click()
    await previewPreference(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false)
    await page.screenshot({ path: testInfo.outputPath(`prompt-${theme}.png`), fullPage: true })
  }
})

test('kota ve backend hataları açık gösterilir', async ({ page }) => {
  await page.route('**/api/scenarios', (route) => route.fulfill({ status: 429, json: { detail: 'Günlük kota doldu; yeni çağrı yapılmadı.' } }))
  await find(page)
  await expect(page.getByText('Günlük kota doldu; yeni çağrı yapılmadı.', { exact: true })).toBeVisible()
  await page.route('**/api/runtime-config', (route) => route.fulfill({ json: { ...runtime, google_available: false, google_unavailable_reason: 'Google işlemleri kapalı.' } }))
  await page.reload()
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeDisabled()
})

test('açık ve koyu tema, klavye, taşma', async ({ page }, testInfo) => {
  for (const theme of ['light', 'dark']) {
    const current = await page.locator('html').getAttribute('data-theme')
    if (current !== theme) await page.getByRole('button', { name: /temaya geç/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const step of ['Yer ve saat', 'Kişiler', 'Öncelikler', 'Öneriler']) {
      await openStep(page, step)
      if (step === 'Kişiler') await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
      const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      expect(overflowing, step).toBe(false)
      await page.screenshot({ path: testInfo.outputPath(`${step}-${theme}.png`), fullPage: true })
    }
  }
  await openStep(page, 'Yer ve saat')
  await page.getByLabel('Şehir', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Tüm türler' })).toBeFocused()
})

test('doğrulanan linkler koordinat olarak aktarılır ve delta değişince yeniden çözülmez', async ({ page }) => {
  let parses = 0
  let scenarioPayload
  await page.route('**/api/locations/parse', (route) => {
    parses++
    return route.fulfill({ json: [1, 2, 3].map((i) => ({ label: `Katılımcı ${i}`, lat: 39.92, lng: 32.85,
      source: 'google_geocoding', location_input_type: 'geocoded_text', error: null, delta_weight: 1 })) })
  })
  page.on('request', (request) => { if (request.url().endsWith('/api/scenarios')) scenarioPayload = request.postDataJSON() })
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const inputs = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  for (const input of await inputs.all()) await input.fill('https://www.google.com/maps?q=Ankara')
  await openPeopleOptions(page)
  await page.getByLabel('Katılımcı 1 ağırlığı').selectOption('2')
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(parses).toBe(1)
  expect(scenarioPayload.participant_locations[0].value).toBe('39.92,32.85')
  expect(scenarioPayload.participant_locations[0].delta_weight).toBe(2)
  await expect(inputs.first()).toHaveValue('https://www.google.com/maps?q=Ankara')
})

test('arama sonrası kota yenilenir; mevcut öneriler yine güncellenebilir', async ({ page }) => {
  let exhausted = false
  let routes = 0
  await page.route('**/api/runtime-config', (route) => route.fulfill({ json: exhausted
    ? { ...runtime, google_available: false, google_remaining_requests: 0, google_unavailable_reason: 'Günlük kota doldu.' }
    : runtime }))
  await page.route('**/api/routes/matrix', async (route) => {
    routes++
    const response = await route.fetch()
    exhausted = true
    await route.fulfill({ response })
  })
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  // The results still belong to these people: they are offered, not another search.
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Önerileri gör' })).toBeEnabled()
  await expect(page.getByText(/Günlük kota doldu/)).toBeVisible()
  await openMore(page)
  await page.getByLabel('En fazla süre (dk)', { exact: true }).fill('90')
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toBeEnabled()
  await page.getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  expect(routes).toBe(1)
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Kişi sayısı: artır' }).click()
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeDisabled()
})

test('kesilen rota adımı aynı senaryoyla sürer; aday araması tekrarlanmaz', async ({ page }) => {
  let routes = 0
  let scenarios = 0
  let candidates = 0
  const ids = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/scenarios') && request.method() === 'POST') scenarios++
    if (request.url().endsWith('/api/candidates/search')) candidates++
  })
  await page.route('**/api/routes/matrix', async (route) => {
    ids.push(route.request().postDataJSON().scenario_id)
    routes++
    if (routes === 1) return route.fulfill({ status: 502, json: { detail: 'Geçici rota hatası.' } })
    const response = await route.fetch()
    return route.fulfill({ response })
  })
  await find(page)
  await expect(page.getByRole('button', { name: 'Rotaları tamamla', exact: true })).toBeEnabled()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await page.waitForTimeout(500)  // sooner it would be the second tap of a double tap, which does not repeat a paid step
  await page.getByRole('button', { name: 'Rotaları tamamla', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(scenarios).toBe(1)
  expect(candidates).toBe(1)
  expect(ids[0]).toBe(ids[1])
})

test('birden fazla mekân türü seçilir, en fazla beşte durur ve istekte hepsi gider', async ({ page }) => {
  let body
  await page.route('**/api/scenarios', async route => { body = route.request().postDataJSON(); await route.abort() })
  await openStep(page, 'Yer ve saat')
  await page.getByRole('button', { name: 'Tüm türler' }).click()
  const sheet = page.getByRole('dialog', { name: 'Mekân türleri' })
  for (const name of ['Paintball ve macera sporları', 'Bowling', 'Sinema', 'Karaoke']) await sheet.getByRole('checkbox', { name, exact: true }).check()
  await expect(sheet.getByRole('status')).toHaveText('5/5 seçili')
  await expect(sheet.getByRole('checkbox', { name: 'Spa ve hamam', exact: true })).toBeDisabled()
  await sheet.getByRole('checkbox', { name: 'Kafe', exact: true }).uncheck()
  await expect(sheet.getByRole('checkbox', { name: 'Spa ve hamam', exact: true })).toBeEnabled()
  await sheet.getByRole('button', { name: 'Tamam' }).click()
  await find(page)
  await expect.poll(() => body?.categories).toEqual(['paintball', 'bowling', 'cinema', 'karaoke'])
  expect(body.category).toBe('paintball')
})

test('her kişi kendi ulaşım biçimini seçer ve istekte kişiye göre gider', async ({ page }) => {
  let body
  await page.route('**/api/locations/parse', route => route.fulfill({ json: [
    { label: 'Katılımcı 1', lat: 39.92, lng: 32.85, source: 'coordinate', location_input_type: 'coordinate', delta_weight: 1 },
    { label: 'Katılımcı 2', lat: 39.93, lng: 32.86, source: 'coordinate', location_input_type: 'coordinate', delta_weight: 1 },
    { label: 'Katılımcı 3', lat: 39.94, lng: 32.87, source: 'coordinate', location_input_type: 'coordinate', delta_weight: 1 }] }))
  await page.route('**/api/scenarios', async route => { body = route.request().postDataJSON(); await route.abort() })
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const fields = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  await fields.nth(0).fill('39.92,32.85'); await fields.nth(1).fill('39.93,32.86'); await fields.nth(2).fill('39.94,32.87')
  await page.getByRole('button', { name: /^Katılımcı 1, ulaşım ve ağırlık: / }).click()
  await page.getByRole('combobox', { name: 'Ulaşım', exact: true }).first().selectOption('transit')
  await find(page)
  await expect.poll(() => body?.participant_locations?.map(p => p.travel_mode)).toEqual(['transit', null, null])
  expect(body.travel_mode).toBe('driving')
})

test('bir kriter değişince diğer çubuklar da hareket eder ve toplam 100 kalır', async ({ page }) => {
  const sliders = criteria(page)
  await openMore(page)
  await sliders.nth(1).fill('10')
  const values = await sliders.evaluateAll(items => items.map(item => Number(item.value)))
  expect(values[1]).toBe(10)
  expect(values.reduce((a, b) => a + b, 0)).toBe(100)
  expect(values[0]).toBeGreaterThan(34)
  expect(values[2]).toBeGreaterThan(33)
})

test('ilk açılışta veri işleme onayı istenir; onay olmadan uygulama açılmaz', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('/')
  await expect(page.getByRole('heading', { name: "Ortayol'a hoş geldiniz" })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Yapay zekâ (Meta Llama 3)' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Google Maps hizmetleri' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toHaveCount(0)
  const accept = page.getByRole('button', { name: 'Kabul et ve devam et' })
  await expect(accept).toBeDisabled()
  await page.getByRole('button', { name: 'Kabul etmiyorum' }).click()
  await expect(page.getByText('Onay vermeden Ortayol kullanılamaz')).toBeVisible()
  await page.getByRole('checkbox').check()
  await accept.click()
  await page.getByRole('button', { name: 'Atla' }).click()
  await expect(page.getByRole('heading', { name: 'Nerede, ne yapacaksınız?', level: 2 })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: "Ortayol'a hoş geldiniz" })).toHaveCount(0)
  await context.close()
})

test('bir kişinin ulaşımı için rota yoksa hangi kişi olduğu söylenir ve aynı rota tekrar istenmez', async ({ page }) => {
  await page.route('**/api/scenarios', route => route.fulfill({ json: { id: 's-422', city: 'Ankara', category: 'cafe', categories: ['cafe'], group_size: 3, travel_mode: 'transit', radius_m: 2500, seed: 42, session_only: true, input_mode: 'synthetic', users: [1, 2, 3].map(i => ({ id: `user-${i}`, label: `Katılımcı ${i}`, lat: 39.9, lng: 32.8 })) } }))
  await page.route('**/api/candidates/search', route => route.fulfill({ json: [{ id: 'p1', scenario_id: 's-422', place_id: 'g1', name: 'Test Kafe', address: '', category: 'cafe', rating: 4, review_count: 1, lat: 39.9, lng: 32.8, provider: 'google' }] }))
  await page.route('**/api/routes/matrix', route => route.fulfill({ status: 422, json: { detail: 'Katılımcı 1 için toplu taşıma rotası bulunamadı. Bu kişinin ulaşım biçimini değiştirip yeniden arayın.' } }))
  await find(page)
  await expect(page.getByText('Katılımcı 1 için toplu taşıma rotası bulunamadı.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Rotaları tamamla' })).toHaveCount(0)
})

const manual = async page => { await openStep(page, 'Kişiler'); await page.getByRole('button', { name: 'Konumları ben gireyim' }).click() }
const places = page => page.getByLabel('Yer adı, link veya koordinat', { exact: true })
const withRooms = page => page.route('**/api/runtime-config', route => route.fulfill({ json: { ...runtime, capabilities: { ...runtime.capabilities, rooms_v1: true, accessibility_v1: true } } }))
const seats = [
  { id: 'seat-aaa', name: 'Ali', ready: true, travel_mode: 'transit', managed: false },
  { id: 'seat-bbb', name: 'Ali', ready: true, travel_mode: null, managed: false },
]
/** After a reload the form begins again, so the host of an open room names the city before the search. */
async function nameCity(page) {
  await openStep(page, 'Yer ve saat')
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('')
  await page.getByLabel('Şehir', { exact: true }).fill('Ankara')
}
/** A room that is already open on the server, with two ready members of the same name. */
async function openRoom(page, { stepFree = false } = {}) {
  await withRooms(page)
  await page.route('**/api/groups/mine', route => route.fulfill({ json: { room: true, name: 'Cuma ekibi', join: 'j'.repeat(43), saved: false, capacity: 8, revision: 1, step_free: stepFree, seats, choices: [], decision: null } }))
  await page.route('**/api/groups/locations', route => route.fulfill({ json: [
    { id: 'seat-aaa', label: 'Ali', lat: 39.911, lng: 32.811, travel_mode: 'transit' }, { id: 'seat-bbb', label: 'Ali', lat: 39.922, lng: 32.822, travel_mode: null }] }))
}

test('yazılan kişiler mod ve kişi sayısı değişince kaybolmaz', async ({ page }) => {
  await withRooms(page)
  await page.reload()
  await enterLocations(page)
  await page.getByLabel('Ad', { exact: true }).nth(2).fill('Zeynep')
  await page.getByRole('button', { name: 'Oda kur', exact: true }).first().click()
  await expect(places(page)).toHaveCount(0)
  await manual(page)
  await expect(places(page).nth(2)).toHaveValue('39.94,32.87')
  await page.getByRole('button', { name: 'Örnek konumlarla dene' }).click()
  await page.getByRole('button', { name: 'Kendi konumlarımı gireceğim' }).click()
  const fewer = page.getByRole('button', { name: 'Kişi sayısı: azalt' }), more = page.getByRole('button', { name: 'Kişi sayısı: artır' })
  await fewer.click()
  await expect(places(page)).toHaveCount(2)
  await expect(fewer).toHaveAttribute('aria-disabled', 'true')
  await more.click()
  await expect(places(page).nth(2)).toHaveValue('39.94,32.87')
  await expect(page.getByLabel('Ad', { exact: true }).nth(2)).toHaveValue('Zeynep')
})

test('açık oda sayfa yenilenince geri gelir; odadan çıkınca üyelerin adı ve yeri formda kalmaz', async ({ page }) => {
  await openRoom(page, { stepFree: true })
  await page.reload()
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('button', { name: 'Oda kur', exact: true }).first()).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Varsayılan ulaşım')).toBeVisible()
  // Somebody in the group needs step-free access: the setting follows and nobody is named.
  const access = page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })
  await expect(access).toBeChecked()
  await expect(page.getByText('Grupta basamaksız erişim ihtiyacı bildirildi; bu ayar açıldı.')).toBeVisible()
  await expect(page.getByText('39.911')).toHaveCount(0)

  // Two members share a name; the weight belongs to the seat, also after the search is deleted and the list is filled again.
  let sent
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') sent = r.postDataJSON() })
  await page.getByLabel('Ali ağırlığı').nth(1).selectOption('2')
  await find(page)
  // The city is not remembered: instead of searching in the wrong one, the page asks for it.
  await expect(page.getByLabel('Şehir', { exact: true })).toBeFocused()
  expect(sent).toBeUndefined()
  await nameCity(page)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(sent.participant_locations.map(p => [p.value, p.delta_weight, p.travel_mode])).toEqual([['39.911,32.811', 1, 'transit'], ['39.922,32.822', 2, null]])
  expect(JSON.stringify(sent)).not.toContain('seat-')
  await expect(page.getByText(/kişiler ve konumları odada kalır; silmek için odayı kapatın/)).toBeVisible()
  await page.getByRole('button', { name: 'Aramayı sil' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await openStep(page, 'Kişiler')
  await expect(page.getByLabel('Ali ağırlığı').nth(1)).toHaveValue('2')
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeEnabled()

  await manual(page)
  await expect(places(page)).toHaveCount(3)
  for (const field of await places(page).all()) await expect(field).toHaveValue('')
  for (const field of await page.getByLabel('Ad', { exact: true }).all()) await expect(field).not.toHaveValue('Ali')
  await expect(access).not.toBeChecked()
})

test('boş konumla arama başlamaz; hangi kişinin eksik olduğu söylenir', async ({ page }) => {
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  await manual(page)
  await places(page).first().fill('39.92,32.85')
  await find(page)
  await expect(page.getByRole('alert')).toHaveText('Katılımcı 2 için başlangıç noktası yazın.')
  // The step with the empty field opens by itself, the field is ready to type in and says what is missing.
  await openStep(page, 'Öncelikler')
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(places(page).nth(1)).toBeFocused()
  await expect(places(page).nth(1)).toBeInViewport()
  await expect(places(page).nth(1)).toHaveAccessibleDescription('Katılımcı 2 için başlangıç noktası yazın.')
  await places(page).nth(1).fill('39.93,32.86')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(posts).toBe(0)
})

test('reddedilen yeni arama eski sonuçları silmez; kabul edilen arama eskisini siler', async ({ page }) => {
  // A room that no longer accepts the results is the one place that offers a new search beside them.
  await openRoom(page)
  await page.route('**/api/groups/ballot', route => route.fulfill({ status: 409, json: { detail: 'Bu sonuçlar gruba ait değil. Yeniden arayın.' } }))
  await page.reload()
  await nameCity(page)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  const steps = []
  let refuse = true
  await page.route('**/api/scenarios', route => refuse ? route.fulfill({ status: 429, json: { detail: 'Günlük kota doldu.' } }) : route.fallback())
  page.on('request', r => { if (/\/api\/scenarios(\/|$)/.test(r.url())) steps.push(r.method()) })
  const searchAgain = async () => {
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    await page.getByRole('button', { name: 'Güncel bilgilerle yeniden ara' }).click()
  }
  await searchAgain()
  const refused = page.getByRole('alert').filter({ hasText: 'Günlük kota doldu.' })
  await expect(refused).toBeInViewport()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  // The old results still answer to other limits.
  await openMore(page)
  await page.getByLabel('En fazla süre (dk)', { exact: true }).fill('90')
  await page.getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  refuse = false
  await searchAgain()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect.poll(() => steps).toEqual(['POST', 'POST', 'DELETE'])
})

test('sunucuda süresi dolan arama bunu söyler ve aynı bilgilerle yeniden aramayı önerir', async ({ page }) => {
  await enterLocations(page)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  const gone = 'Bu arama artık sunucuda yok; süresi dolmuş veya silinmiş olabilir. Yeniden arayın.'
  let lost = true
  await page.route('**/api/recommendations', route => lost ? route.fulfill({ status: 404, json: { detail: gone } }) : route.fallback())
  await openMore(page)
  await page.getByLabel('En fazla süre (dk)', { exact: true }).fill('90')
  await page.getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(page.getByRole('alert')).toContainText(gone)
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toHaveCount(0)
  lost = false
  await page.getByRole('alert').getByRole('button', { name: 'Yeniden ara' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('arama bitince odak sonuç başlığına gelir; ilerleme ve sonuç ekran okuyucuya söylenir', async ({ page }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/routes/matrix', async route => { await gate; await route.fallback() })
  await find(page)
  const said = page.locator('main > [role=status]')
  await expect(said).toHaveText('Yol süreleri hesaplanıyor')
  await expect(page.getByRole('list', { name: 'Akış durumu' }).getByRole('listitem').filter({ hasText: 'Yol süreleri' })).toHaveAttribute('aria-current', 'step')
  release()
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeFocused()
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeInViewport()
  await expect(said).toHaveText('3 öneri bulundu.')
  // The card is read with its facts, not with a label that hides them.
  const card = page.locator('.recommendation-card .card-main').first()
  expect(await card.getAttribute('aria-label')).toBeNull()
  await expect(page.getByRole('button', { name: /En uzun yol \d+ dk · fark \d+ dk/ })).toHaveCount(3)
  await expect((await openPlace(page)).getByText(/^Ortalama \d+ dk\./)).toBeVisible()
})
