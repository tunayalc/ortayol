import { test, expect, acceptConsent, criteria, find, openMore, openStep, openWish, stepOf, unfold } from './helpers.js'

const conditions = { budget_limit: { amount: 2000, scope: 'group', currency: 'TRY' }, excluded_categories: ['museum'], required_features: [] }
const proposal = { source: 'ollama', model: 'llama3:8b', warnings: [], questions: [],
  brief: { city: 'Ankara', area: '', group_size: 4, duration_minutes: 120, budget: 'low', environment: 'any', pace: 'relaxed', interests: [], conditions } }

test.beforeEach(async ({ page }) => {
  await acceptConsent(page)
  await page.route('**/api/health', route => route.fulfill({ json: { ai_ready: true, ai_provider: 'ollama', ai_model: 'llama3:8b', google_configured: false } }))
  await page.goto('/')
})

const planner = page => page.getByRole('region', { name: 'Buluşma planı', exact: true })
const priorities = page => stepOf(page, 'Neye önem veriyorsunuz?')
async function openPlan(page) {
  await page.getByRole('button', { name: 'Buluşma planı', exact: true }).click()
  await unfold(planner(page), 'Kendi cümlenizle anlatın')
  await page.getByLabel('Buluşmayı anlat').fill('Dört kişi toplam 2000 TL, müze olmasın.')
}

async function overrideRuntime(page, changes) {
  const response = await page.request.get('/api/runtime-config')
  expect(response.ok()).toBe(true)
  const json = { ...await response.json(), ...changes }
  await page.route('**/api/runtime-config', route => route.fulfill({ json }))
}

test('preview cancel keeps current values; approved transfer preserves conditions without Google', async ({ page }) => {
  const paid = []
  page.on('request', r => { if (/\/(scenarios|candidates\/search|routes\/matrix)$/.test(r.url())) paid.push(r.url()) })
  await page.route('**/api/plans/interpret', route => route.fulfill({ json: proposal }))
  await openPlan(page)
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await expect(page.getByLabel('Taslak TL bütçesi', { exact: true })).toHaveValue('2000')
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Vazgeç', exact: true }).click()
  await expect(page.locator('#plan-wish')).toBeFocused()  // the pressed button is gone, the keyboard goes on from its row
  await expect(planner(page).getByLabel('TL bütçesi', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await page.getByRole('button', { name: 'Taslağı kullan' }).click()
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await page.getByRole('button', { name: 'Ortayol’da mekân bul' }).first().click()
  await page.getByRole('button', { name: 'Bilgileri aktar' }).click()
  await openMore(page)
  const preferences = priorities(page)
  await unfold(preferences, 'Kesin koşullar ve TL bütçesi')
  await expect(preferences.getByLabel('TL bütçesi', { exact: true })).toHaveValue('2000')
  await expect(preferences.getByLabel('Bütçenin kapsamı', { exact: true })).toHaveValue('group')
  const excluded = preferences.getByRole('group', { name: 'Hariç tutulan mekânlar', exact: true })
  await expect(excluded.getByRole('button', { name: 'Müze olmasın: kaldır' })).toBeVisible()
  await excluded.getByRole('button', { name: 'Değiştir' }).click()
  await expect(page.getByRole('dialog', { name: 'İstemediğiniz mekân türleri' }).getByLabel('Müze olmasın')).toBeChecked()
  expect(paid).toHaveLength(0)
})

test('istenmeyen türler aranıp seçilir, adımda kısa durur ve aramayla gönderilir', async ({ page }) => {
  await openMore(page)
  const preferences = priorities(page)
  await unfold(preferences, 'Kesin koşullar ve TL bütçesi')
  const excluded = preferences.getByRole('group', { name: 'Hariç tutulan mekânlar', exact: true }), sheet = page.getByRole('dialog', { name: 'İstemediğiniz mekân türleri' })
  // Nothing is chosen: one line instead of a row for every kind.
  await expect(excluded.getByRole('button')).toHaveText(['Tür seç'])
  await expect(page.getByRole('checkbox', { name: / olmasın$/ })).toHaveCount(0)
  await excluded.getByRole('button', { name: 'Tür seç' }).click()
  for (const [words, name] of [['muze', 'Müze'], ['BAR', 'Bar ve pub']]) {
    await sheet.getByRole('searchbox', { name: 'Tür ara' }).fill(words)
    await sheet.getByLabel(`${name} olmasın`).check()
  }
  await expect(sheet.getByRole('status').filter({ hasText: '2 seçili' })).toBeVisible()
  // Back closes the sheet and stays on the step; its opener has the focus again.
  await page.goBack()
  await expect(sheet).toHaveCount(0)
  await expect(preferences).toBeVisible()
  await expect(excluded.getByRole('button', { name: 'Değiştir' })).toBeFocused()
  await excluded.getByRole('button', { name: 'Bar ve pub olmasın: kaldır' }).click()
  await expect(excluded.getByRole('button', { name: 'Değiştir' })).toBeFocused()
  await expect(excluded.getByRole('button')).toHaveText(['Değiştir', 'Müze olmasın'])
  const ranking = page.waitForRequest('**/api/recommendations')
  await find(page)
  expect((await ranking).postDataJSON().conditions.excluded_categories).toEqual(['museum'])
})

test('plan isteği saat, öncelik ve erişim alanlarını adıyla gönderir; bu özelliği olmayan sunucuya göndermez', async ({ page }) => {
  const sent = []
  await page.route('**/api/plans/interpret', route => { sent.push(route.request().postDataJSON().current); return route.fulfill({ json: proposal }) })
  const ask = async count => { await openPlan(page); await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click(); await expect.poll(() => sent.length).toBe(count) }
  await ask(1)
  expect(sent[0]).toMatchObject({ mobility: null, accessible: null, time_window: null })
  const { capabilities } = await (await page.request.get('/api/runtime-config')).json()
  await overrideRuntime(page, { capabilities: { ...capabilities, wishes_v1: false } })
  await page.reload()
  await ask(2)
  for (const key of ['mobility', 'accessible', 'time_window']) expect(sent[1]).not.toHaveProperty(key)
})

test('late model response never overwrites a manual plan edit', async ({ page }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/plans/interpret', async route => { await gate; await route.fulfill({ json: proposal }) })
  await openPlan(page)
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await expect(page.getByText('Taslak yorumlanıyor. Mevcut bilgiler henüz değişmedi.')).toBeVisible()
  await page.getByLabel('Plan şehri', { exact: true }).fill('İzmir')
  release()
  await expect(page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' })).toBeEnabled()
  await expect(page.getByRole('heading', { name: 'Taslağı incele' })).toHaveCount(0)
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('İzmir')
})

test('manual plan can finish while a late model request is still pending', async ({ page }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/plans/interpret', async route => { await gate; await route.fulfill({ json: proposal }) })
  await openPlan(page)
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await page.getByLabel('Plan şehri', { exact: true }).fill('İzmir')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('3')
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Ortayol’da mekân bul' })).toHaveCount(3)
  release()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('İzmir')
  await expect(page.getByRole('heading', { name: 'Taslağı incele' })).toHaveCount(0)
})

test('clarification blocks application without changing the form', async ({ page }) => {
  await page.route('**/api/plans/interpret', route => route.fulfill({ json: { ...proposal, questions: ['Bütçe kişi başına mı, toplam mı?'] } }))
  await openPlan(page)
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await expect(page.getByRole('button', { name: 'Taslağı kullan' })).toBeDisabled()
  await expect(page.getByText('Bütçe kişi başına mı, toplam mı?')).toBeVisible()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('')
})

test('venue Llama delay allows manual controls; stale response is discarded', async ({ page }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/preferences/interpret', async route => { await gate; await route.fulfill({ json: {
    criterion_weights: { rating: 34, cost: 70, proximity: 33 }, participant_proximity_weights: { 'user-1': 1, 'user-2': 1, 'user-3': 1 },
    min_rating: null, max_duration_minutes: null, source: 'ollama', model: 'llama3:8b', explanation: 'Test', warnings: [],
  } }) })
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Fiyat önemli olsun.')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByText('İsteğiniz yorumlanıyor; mevcut ayarlar korunuyor.')).toBeVisible()
  await page.getByRole('button', { name: /Puan öncelikli/ }).click()
  await expect(criteria(page).first()).toHaveValue('60')
  release()
  await expect(page.getByRole('button', { name: 'Öneri oluştur' })).toBeEnabled()
  await expect(page.getByText('Önerilen değerler', { exact: true })).toHaveCount(0)
})

test('absolute session expiry removes private inputs and results', async ({ page }) => {
  await page.clock.install()
  await overrideRuntime(page, { session_ttl_seconds: 8 })
  await page.reload()
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Kişi sayısı: artır' }).click()
  await page.getByText('Basamaksız erişim gerekli').click()
  await openMore(page)
  await page.getByRole('button', { name: /Puan öncelikli/ }).click()
  await page.getByRole('group', { name: 'Düşük karbon' }).getByRole('button', { name: 'Önemli', exact: true }).click()
  await page.getByRole('button', { name: 'Öneri sayısı: artır' }).click()
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(4)
  await page.clock.fastForward(8100)
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  // Everything starts again, so the first step opens and says why.
  await expect(page.getByRole('alert')).toContainText('Oturum süresi doldu')
  await expect(page.getByRole('alert')).toBeInViewport()
  await expect(page.locator('#session-notice')).toBeFocused()
  await expect(page.getByRole('button', { name: 'Saat fark etmez' })).toHaveAttribute('aria-pressed', 'true')
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })).not.toBeChecked()
  await expect(page.getByRole('group', { name: 'Kişi sayısı' }).getByRole('status')).toHaveText('3')
  await openMore(page)
  await expect(page.getByLabel('İsteğiniz')).toHaveValue('')
  await expect(page.locator('.profile-control .active')).toContainText('Dengeli')
  await expect(page.getByRole('group', { name: 'Düşük karbon' }).getByRole('button', { name: 'Önemsiz' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', { name: 'Öneri sayısı' }).getByRole('status')).toHaveText('3')
})

test('unknown price keeps the budget and entered costs reuse routes', async ({ page }) => {
  let routeRequests = 0
  page.on('request', request => { if (request.url().endsWith('/routes/matrix')) routeRequests++ })
  await openMore(page)
  await unfold(priorities(page), 'Kesin koşullar ve TL bütçesi')
  await priorities(page).getByLabel('TL bütçesi', { exact: true }).fill('2000')
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.getByText('Uygun mekân bulunamadı', { exact: true })).toBeVisible()
  await expect(stepOf(page, 'Önerilen yerler').locator('.empty-results')).toContainText('Bütçe sınırı')
  await expect(page.getByRole('button', { name: 'Bütçe sınırını kaldır' })).toBeVisible()
  await openStep(page, 'Öncelikler')
  const costs = page.getByRole('group', { name: 'Adayların kişi başı maliyeti' }).getByRole('spinbutton')
  await expect(costs).toHaveCount(12)
  for (const input of await costs.all()) await input.fill('250')
  await page.getByRole('button', { name: 'Sonuçları güncelle', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(routeRequests).toBe(1)
})

test('a server without these features cannot silently discard conditions or context', async ({ page }) => {
  await overrideRuntime(page, { capabilities: {} })
  await page.reload()
  let mutations = 0
  page.on('request', r => { if (r.method() === 'POST') mutations++ })
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Fiyat önemli olsun')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByRole('alert')).toContainText('Sunucu bağlamı koruyan')
  await openMore(page)
  await unfold(priorities(page), 'Kesin koşullar ve TL bütçesi')
  await priorities(page).getByLabel('TL bütçesi', { exact: true }).fill('2000')
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Sunucu kesin koşulları henüz desteklemiyor')
  expect(mutations).toBe(0)
})

test('phone landscape, tablet, desktop, long labels and reduced motion fit', async ({ page }) => {
  await openPlan(page)
  await page.getByLabel('Plan şehri', { exact: true }).fill('Çok uzun bir şehir ve semt başlığı')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[390, 844], [844, 390], [768, 1024], [1440, 1000]]) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark']) {
      await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    }
  }
  // The steps of the plan open from the keyboard too, and the focus goes to the step that opened.
  const plans = page.getByRole('navigation', { name: 'Plan adımları' }).getByRole('button', { name: /^Planlar/ })
  await plans.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Plan fikirleri' })).toBeFocused()
  expect(await page.locator('meta[name=viewport]').getAttribute('content')).not.toMatch(/user-scalable=no|maximum-scale=1/)
})

async function wish(page, text) {
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill(text)
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByText('Önerilen değerler', { exact: true })).toBeVisible()
}
const changes = page => page.getByRole('list', { name: 'Uygulanırsa değişecekler' })

test('istek modelsiz de anlaşılır; değişecek her ayar önce düz yazıyla gösterilir', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { ai_ready: false, ai_status: 'disabled', google_configured: false } }))
  await page.reload()
  await openWish(page)
  await expect(page.getByText(/Yapay zekâ şu anda kapalı/)).toBeVisible()
  await wish(page, 'Cumartesi öğleden sonra buluşalım, herkes eşit yol gitsin, çevreci olsun, basamaksız olsun.')
  await expect(changes(page)).toContainText(/Saat aralığı: Cumartesi .* \(şu an seçili değil\)/)
  await expect(changes(page)).toContainText('Düşük karbon: ')
  await expect(changes(page)).toContainText('Basamaksız erişim: gerekli (şu an gerekli değil)')
  await expect(page.getByLabel('Gün', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Değerleri uygula' }).click()
  await expect(page.getByRole('group', { name: 'Düşük karbon' }).getByRole('button', { name: 'Önemsiz' })).toHaveAttribute('aria-pressed', 'false')
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })).toBeChecked()
  await openStep(page, 'Yer ve saat')
  await expect(page.getByLabel('Gün', { exact: true })).toBeVisible()
})

test('sonuç varken basamaksız erişim isteyen öneri eski sonuçları kaldırır ve yeni arama ister', async ({ page }) => {
  let scenarios = 0
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') scenarios++ })
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await wish(page, 'Basamaksız bir yer olsun, tekerlekli sandalye ile geleceğiz.')
  await expect(page.getByText(/Bu değişiklik yeni arama gerektirir/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Uygula ve yeniden ara' })).toBeEnabled()
  await page.getByRole('button', { name: 'Değerleri uygula' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await expect(page.getByText(/Basamaksız erişim ayarı değişti; önceki sonuçlar kaldırıldı/)).toBeVisible()
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })).toBeChecked()
  expect(scenarios).toBe(1)
  await find(page)
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  await expect(page.getByText(/önceki sonuçlar kaldırıldı/)).toHaveCount(0)
  expect(scenarios).toBe(2)
})

test('boş sonuç nedenini söyler ve doğru sınırı tek dokunuşla kaldırır', async ({ page }) => {
  let scenarios = 0
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') scenarios++ })
  await openMore(page)
  await page.getByLabel('En az puan', { exact: true }).fill('5')
  await find(page)
  const empty = page.locator('.empty-results')
  await expect(empty.getByText('Uygun mekân bulunamadı')).toBeVisible()
  await expect(empty.getByText(/en az 5 puan koşuluna uymadı/)).toBeVisible()
  await expect(empty.getByRole('listitem')).toHaveCount(1)
  await expect(empty.getByRole('button', { name: 'Süre sınırını kaldır' })).toHaveCount(0)
  await empty.getByRole('button', { name: 'Mekân türünü değiştir' }).click()
  const types = page.getByRole('dialog', { name: 'Mekân türleri' })
  await expect(types.getByRole('heading', { name: 'Mekân türleri' })).toBeFocused()
  await expect(types.getByRole('checkbox', { name: 'Kafe', exact: true })).toBeChecked()
  await types.getByRole('button', { name: 'Tamam' }).click()
  await openStep(page, 'Öneriler')
  await empty.getByRole('button', { name: 'Puan sınırını kaldır' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(page.getByLabel('En az puan', { exact: true })).toHaveValue('')
  expect(scenarios).toBe(1)
})
