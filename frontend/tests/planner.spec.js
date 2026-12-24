import { test, expect, acceptConsent, openStep, unfold } from './helpers.js'

test.beforeEach(async ({ page }) => {
  await acceptConsent(page)
  await page.route('**/api/health', route => route.fulfill({ json: { ai_ready: true, ai_model: 'llama3:8b', google_configured: false } }))
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Ortayol bölümleri' }).getByRole('button', { name: 'Buluşma planı' }).click()
})
const tellStory = async (page, text) => { await unfold(page.locator('.plan-story'), 'Kendi cümlenizle anlatın'); await page.getByLabel('Buluşmayı anlat', { exact: true }).fill(text) }

test('plan is independently usable; optional transfer does not launch paid search', async ({ page }, testInfo) => {
  const paid = []
  page.on('request', request => { if (/\/(scenarios|locations\/parse|candidates\/search|routes\/matrix)$/.test(request.url())) paid.push(request.url()) })
  await page.getByLabel('Plan şehri', { exact: true }).fill('İzmir')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('4')
  await page.getByRole('combobox', { name: 'Bütçe tercihi', exact: true }).selectOption('low')
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
  await page.getByRole('button', { name: 'Planı incele', exact: true }).first().click()
  await expect(page.locator('.plan-steps:visible')).toHaveCount(1)
  expect(paid).toHaveLength(0)
  await page.getByRole('navigation', { name: 'Ortayol bölümleri' }).getByRole('button', { name: 'Mekân bul', exact: true }).click()
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('Ankara')
  await page.getByRole('button', { name: 'Buluşma planı', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
  await page.getByRole('button', { name: 'Ortayol’da mekân bul', exact: true }).first().click()
  await page.getByRole('button', { name: 'Planda kal', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
  for (const dark of [false, true]) {
    const toggle = page.getByRole('button', { name: dark ? 'Koyu temaya geç' : 'Açık temaya geç', exact: true })
    if (await toggle.isVisible()) await toggle.click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`planner-${dark ? 'dark' : 'light'}.png`), fullPage: true })
  }
  await page.getByRole('button', { name: 'Ortayol’da mekân bul', exact: true }).first().click()
  await page.getByRole('button', { name: 'Bilgileri aktar', exact: true }).click()
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('İzmir')
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('group', { name: 'Kişi sayısı' }).getByRole('status')).toHaveText('4')
  const locations = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  await expect(locations).toHaveCount(4)
  for (const field of await locations.all()) await expect(field).toHaveValue('')
  expect(paid).toHaveLength(0)
  await page.getByRole('button', { name: 'Buluşma planı', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
})

test('B planı ayrı kalır; yalnız seçilen kapalı alan taslağı aktarılır', async ({ page }) => {
  let calls=0
  page.on('request', r=>{if(/\/(scenarios|candidates\/search|routes\/matrix)$/.test(r.url())) calls++})
  await page.getByLabel('Plan şehri', {exact:true}).fill('Ankara')
  await page.getByLabel('Kaç kişisiniz?', {exact:true}).fill('3')
  await page.getByRole('checkbox',{name:'Doğa',exact:true}).check()
  await page.getByRole('checkbox',{name:/Yağmur ihtimaline karşı/}).check()
  await page.getByRole('button',{name:'Plan öner',exact:true}).click()
  await expect(page.getByText('Parkta birlikte zaman',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'B planı için mekân bul'}).click()
  await page.getByRole('button',{name:'Bilgileri aktar',exact:true}).click()
  await expect(page.getByRole('group', { name: 'Mekân türü' }).getByRole('button', { name: 'Kütüphane', pressed: true })).toBeVisible()
  expect(calls).toBe(0)
})

test('Llama interpretation is a preview, not an automatic setting change', async ({ page }) => {
  await page.route('**/api/plans/interpret', route => route.fulfill({ json: { source: 'ollama', model: 'llama3:8b', warnings: [],
    brief: { city: 'İstanbul', area: 'Kadıköy', group_size: 5, duration_minutes: 90, budget: 'low', environment: 'indoor', pace: 'relaxed', interests: ['conversation'] } } }))
  await tellStory(page, 'İstanbul Kadıköy, beş kişi sohbet edelim.')
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await expect(page.getByRole('heading', { name: 'Taslağı incele' })).toBeVisible()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Taslağı kullan', exact: true }).click()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('İstanbul')
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(1)
})

test('boş “Planlar” adımından istenen planlar gelince başlık odağı alır', async ({ page }) => {
  await page.getByLabel('Plan şehri', { exact: true }).fill('Ankara')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('3')
  await page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: /^Planlar/ }).click()
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
  await expect(page.locator('#plans-heading')).toBeFocused()
})

test('missing context and incompatible constraints do not fabricate plans', async ({ page }) => {
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  // The question stands at the field that answers it, and the field is ready to type in.
  await expect(page.getByText('Hangi şehirde buluşacaksınız?')).toBeVisible()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toBeFocused()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveAccessibleDescription('Hangi şehirde buluşacaksınız?')
  await page.getByLabel('Plan şehri', { exact: true }).fill('Ankara')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('3')
  await page.getByRole('combobox', { name: 'Ortam', exact: true }).selectOption('outdoor')
  await page.getByRole('checkbox', { name: 'Çalışma', exact: true }).check()
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.getByText(/Bu süre, ortam ve ilgi alanıyla/)).toBeVisible()
  await expect(page.locator('.plan-card')).toHaveCount(0)
  await page.getByLabel('Plan şehri', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('İlçe veya semt (isteğe bağlı)')).toBeFocused()
})

test('model outage leaves manual planner usable', async ({ page }) => {
  await page.route('**/api/plans/interpret', route => route.fulfill({ status: 503, json: { detail: 'Llama bağlantısı kurulamadı.' } }))
  await tellStory(page, 'Ankara üç kişi buluşalım.')
  await page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' }).click()
  await expect(page.getByRole('alert')).toContainText('Llama bağlantısı kurulamadı.')
  await expect(page.getByRole('button', { name: 'Anlattıklarımdan taslak çıkar' })).toBeFocused()
  await page.getByLabel('Plan şehri', { exact: true }).fill('Ankara')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('3')
  // The keyboard stays where the message is when the plans do not come.
  await page.route('**/api/plans/recommend', route => route.fulfill({ status: 500, json: { detail: 'Planlar şu anda hazırlanamadı.' } }), { times: 1 })
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Planlar şu anda hazırlanamadı.')
  await expect(page.getByRole('group', { name: 'Sonraki adım' })).toBeFocused()
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await expect(page.locator('.plan-card')).toHaveCount(3)
})

test('Planı temizle bütün alanları boşaltır', async ({ page }) => {
  await page.getByLabel('Plan şehri', { exact: true }).fill('Ankara')
  await tellStory(page, 'Ankara üç kişi buluşalım.')
  await page.getByRole('button', { name: 'Planı temizle' }).click()
  await expect(page.getByLabel('Plan şehri', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Buluşmayı anlat', { exact: true })).toHaveValue('')
})

test('plan saat, öncelik ve erişim ayarını taşır; planda geçmeyen ayar formda kalır', async ({ page }) => {
  const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  let carried = { mobility: { fairness: 50, carbon: 30, avoid_crowds: true }, accessible: true, time_window: { date: soon, start: '15:00', end: '18:00', step_minutes: 60 } }
  await page.route('**/api/plans/recommend', async route => {
    const result = await (await route.fetch()).json()
    for (const plan of result.plans) Object.assign(plan.handoff, carried)
    await route.fulfill({ json: result })
  })
  const openTransfer = async () => {
    await page.getByRole('navigation', { name: 'Ortayol bölümleri' }).getByRole('button', { name: 'Buluşma planı' }).click()
    await page.getByRole('navigation', { name: 'Plan adımları' }).getByRole('button', { name: /^Bilgiler/ }).click()
    await page.getByLabel('Plan şehri', { exact: true }).fill('İzmir')
    await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('3')
    await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
    await page.getByRole('button', { name: 'Ortayol’da mekân bul', exact: true }).first().click()
  }
  const values = async () => {
    await expect(page.getByLabel('Gün', { exact: true })).toHaveValue(soon)
    await expect(page.getByLabel('En erken')).toHaveValue('15:00')
    await openStep(page, 'Kişiler')
    await expect(page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })).toBeChecked()
    await openStep(page, 'Öncelikler')
    await expect(page.getByRole('group', { name: 'Herkese adil yol süresi' }).getByRole('button', { name: 'Çok önemli' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('group', { name: 'Düşük karbon' }).getByRole('button', { name: 'Önemli', exact: true })).toHaveAttribute('aria-pressed', 'true')
  }
  await openTransfer()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('15:00–18:00, saatte bir')
  await expect(dialog).toContainText('Basamaksız erişim: gerekli')
  await page.getByRole('button', { name: 'Bilgileri aktar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Nerede, ne yapacaksınız?' })).toBeFocused()
  await values()
  carried = { mobility: null, accessible: null, time_window: null }
  await openTransfer()
  await expect(dialog).not.toContainText('Basamaksız erişim: gerekli')
  await page.getByRole('button', { name: 'Bilgileri aktar', exact: true }).click()
  await values()
})
