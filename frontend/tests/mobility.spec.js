import { readFileSync } from 'node:fs'
import { test, expect, acceptConsent, find, openPlace, openStep, stepOf, unfold } from './helpers.js'

test('adalet, karbon, erişilebilirlik ve saat aralığı isteğe gider; sonuçlarda görünür', async ({ page }) => {
  await acceptConsent(page)
  let scenarioBody, recommendBody
  page.on('request', request => {
    if (request.url().endsWith('/api/scenarios') && request.method() === 'POST') scenarioBody = request.postDataJSON()
    if (request.url().endsWith('/api/recommendations')) recommendBody = request.postDataJSON()
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await page.getByLabel('En erken').fill('15:00')
  await page.getByLabel('En geç').fill('18:00')
  // Without a timetable for this city the time window changes nothing, and the app says so.
  await unfold(page.locator('.meeting-time'), 'Nasıl çalışır?')
  await expect(page.getByText(/yalnızca açık sefer verisi olan şehirlerde/)).toBeVisible()
  await openStep(page, 'Kişiler')
  await page.getByText('Basamaksız erişim gerekli').click()
  await page.getByRole('button', { name: 'Öncelikler', exact: true }).click()
  await page.getByRole('group', { name: 'Herkese adil yol süresi' }).getByRole('button', { name: 'Çok önemli' }).click()
  await page.getByRole('group', { name: 'Düşük karbon' }).getByRole('button', { name: 'Önemli', exact: true }).click()
  await page.getByText('Kalabalık saatlerden kaçın').click()
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  expect(scenarioBody.accessible).toBe(true)
  expect(scenarioBody.time_window).toMatchObject({ start: '15:00', end: '18:00', step_minutes: 60 })
  expect(recommendBody.mobility).toEqual({ fairness: 50, carbon: 30, avoid_crowds: true })
  // Sample places are all step-free when access is required; fairness and carbon show on every card.
  const card = page.locator('.recommendation-card').first()
  await expect(card.getByText('Erişilebilir giriş')).toBeVisible()
  await expect(card.getByText(/kg CO₂/)).toBeVisible()
  await expect(card.getByText(/Çok adil|Adil|Dengesiz/)).toBeVisible()
  await expect((await openPlace(page)).getByRole('heading', { name: 'Adalet ve çevre' })).toBeVisible()
  await page.keyboard.press('Escape')
  // The hours that were asked for are missing, so the reason is not folded away.
  await expect(page.getByRole('region', { name: 'Sonuç notları' }).getByText(/saat önerilmedi/)).toBeVisible()
  // No agreed time, so there is nothing to put into a calendar.
  await expect(page.getByRole('button', { name: /^Takvime ekle/ })).toHaveCount(0)
})

const cards = page => page.locator('.recommendation-card')
const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** The test server has no timetables, so what a covered city would answer is added here. */
async function withTimetable(page) {
  await page.route('**/api/recommendations', async route => {
    const response = await route.fetch(), result = await response.json()
    for (const item of result.recommendations) Object.assign(item, {
      meeting_time: 'Cumartesi 16:00', meeting_at: '2027-01-09T16:00', time_reason: 'Denenen saatler içinde en uzun yolculuk bu saatte en kısa: 32 dk (18:00 için 47 dk).',
      time_options: [{ time: '15:00', longest_minutes: 38 }, { time: '16:00', longest_minutes: 32 }, { time: '17:00', longest_minutes: null }, { time: '18:00', longest_minutes: 47 }],
      opening_hours: '09:00–23:00', crowd_level: 'Orta',
      per_user: item.per_user.map((user, i) => ({ ...user, travel_mode: 'transit', leave_at: ['15:20', '15:35', '15:43'][i], rides: [2, 1, 0][i], co2_kg: [0.8, 0.4, 0][i] })),
    })
    result.warnings = ['Toplu taşıma süreleri İzmir Büyükşehir Belediyesi Açık Veri sefer verisiyle hesaplandı.']
    await route.fulfill({ json: result })
  })
}

test('sonuçta önerilen saat, kişilerin çıkış saati, aktarma ve karşılaştırılan saatler görünür', async ({ page }) => {
  await acceptConsent(page)
  await withTimetable(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  await expect(cards(page).first().getByText('Cumartesi 16:00')).toBeVisible()
  await expect(cards(page).first().getByRole('button', { name: /Önerilen buluşma saati: Cumartesi 16:00/ })).toBeVisible()
  const name = await cards(page).first().getByRole('heading').textContent(), download = page.waitForEvent('download')
  await cards(page).first().getByRole('button', { name: `Takvime ekle: ${name}` }).click()
  const saved = await download, calendar = readFileSync(await saved.path(), 'utf8')
  expect(saved.suggestedFilename()).toBe('bulusma.ics')
  for (const line of ['DTSTART:20270109T130000Z', 'DTEND:20270109T150000Z', `SUMMARY:Buluşma: ${name}`]) expect(calendar).toContain(line)
  expect(calendar).not.toMatch(/Kişi 1|15:20/)
  const detail = await openPlace(page)
  await expect(detail.getByText('Önerilen buluşma saati: Cumartesi 16:00')).toBeVisible()
  await expect(detail.getByText(/bu saatte en kısa: 32 dk/)).toBeVisible()
  // The trips come first; the hours that were compared wait in a closed row.
  await unfold(detail, 'Denenen saatler')
  await expect(detail.getByRole('list', { name: 'Denenen saatler ve en uzun yol' }).getByRole('listitem')).toHaveText(['15:00 38 dk', '16:00 (önerilen) 32 dk', '17:00 uygun değil', '18:00 47 dk'])
  await expect(detail.getByText('09:00–23:00')).toBeVisible()
  await expect(detail.getByText('Genel saat örüntüsü, canlı veri değil.')).toBeVisible()
  await expect(detail.getByText("en geç 15:20'de çıkmalı · 1 aktarma · 0,8 kg CO₂")).toBeVisible()
  await expect(detail.getByText("en geç 15:35'te çıkmalı · aktarmasız · 0,4 kg CO₂")).toBeVisible()
  await expect(detail.getByText("en geç 15:43'te çıkmalı · yürüyerek")).toBeVisible()
  await unfold(detail, 'Adalet ve çevre')
  await expect(detail.getByText('Herkes araçla gelseydi')).toBeVisible()
  await unfold(detail, 'Neden bu mekân?')
  // Fairness counts from the start, so it has a bar; carbon was not chosen and has none.
  await expect(detail.getByText(/Adil yol süresi · sıralamaya etkisi %30/)).toBeVisible()
  await expect(detail.getByText(/Düşük karbon · sıralamaya etkisi/)).toHaveCount(0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    await detail.screenshot({ path: test.info().outputPath(`times-${theme}.png`) })
  }
  await page.keyboard.press('Escape')
  await unfold(page, 'Süreler hakkında 1 not')
  await expect(page.getByRole('region', { name: 'Sonuç notları' })).toContainText('İzmir Büyükşehir Belediyesi Açık Veri')
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await sideways(page)).toBeLessThanOrEqual(0)
  // Phones whose letters are wider than ours.
  await page.addStyleTag({ content: '* { font-family: Verdana, "DejaVu Sans", sans-serif !important; letter-spacing: .04em !important }' })
  expect(await sideways(page)).toBeLessThanOrEqual(0)
})

test('saat aralığı göndermeden önce kontrol edilir; geçmiş gün ve saatler seçilemez', async ({ page }) => {
  await acceptConsent(page)
  await page.clock.setFixedTime(new Date('2026-12-22T21:30:00Z'))  // already the 23rd in Turkey
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  const day = page.getByLabel('Gün', { exact: true }), from = page.getByLabel('En erken'), to = page.getByLabel('En geç')
  await expect(day).toHaveValue('2026-12-26')
  await expect(day).toHaveAttribute('min', '2026-12-23')
  await expect(day).toHaveAttribute('max', '2027-02-21')
  await expect(from).toHaveValue('14:00')
  await expect(to).toHaveValue('19:00')
  await to.fill('13:00')
  await expect(page.locator('#window-problem')).toContainText('En geç saat, en erken saatten sonra olmalı')
  await expect(to).toHaveAttribute('aria-invalid', 'true')
  await find(page)
  // The step with the wrong hour opens by itself and the field is ready to be corrected.
  await expect(to).toBeFocused()
  await expect(to).toBeInViewport()
  await from.fill('08:00'); await to.fill('22:00')
  await page.getByLabel('Denenecek saatler').selectOption('30')
  await expect(page.locator('#window-problem')).toContainText('çok fazla saat var')
  await page.getByLabel('Denenecek saatler').selectOption('120')
  await expect(page.locator('#window-problem')).toHaveCount(0)
  await day.fill('2026-12-22')
  await expect(page.locator('#window-problem')).toContainText('Seçtiğiniz gün geçti')
  expect(posts).toBe(0)
})

test('saatleri değiştirmek aynı mekânları yeniden sıralar; aralığı kapatmak yeni arama ister', async ({ page }) => {
  await acceptConsent(page)
  const calls = []
  let last
  page.on('request', r => { if (r.method() === 'POST') { calls.push(new URL(r.url()).pathname); if (r.url().endsWith('/recommendations')) last = r.postDataJSON() } })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  await expect(cards(page)).toHaveCount(3)
  expect(last.notice).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  calls.length = 0
  await openStep(page, 'Yer ve saat')
  await page.getByLabel('En erken').fill('16:00')
  await expect(cards(page)).toHaveCount(3)
  // The button to sort them again is on the screen, without a search for it.
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(page.getByRole('button', { name: 'Sonuçları güncelle' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeFocused()
  expect(calls).toEqual(['/api/recommendations'])
  expect(last.time_window.start).toBe('16:00')
  await openStep(page, 'Yer ve saat')
  await page.getByRole('button', { name: 'Saat fark etmez' }).click()
  await expect(cards(page)).toHaveCount(0)
  await expect(page.getByText(/Saat aralığı kaldırıldı; önceki sonuçlar kaldırıldı/)).toBeVisible()
  expect(calls).toHaveLength(1)
  // Only the search is missing now, so it is offered right here; the note stays with the step it is about.
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Devam' }).click()
  await expect(page.getByText(/önceki sonuçlar kaldırıldı/)).toHaveCount(0)
})

test('yanlış saatle “Sonuçları güncelle” her adımdan saat alanına götürür', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  await expect(cards(page)).toHaveCount(3)
  await openStep(page, 'Yer ve saat')
  const to = page.getByLabel('En geç'), again = page.getByRole('button', { name: 'Sonuçları güncelle' })
  await to.fill('10:00')
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  // From this step, from another one and once more: the field takes the focus and its remark is on the screen every time.
  for (const step of ['Yer ve saat', 'Öncelikler', 'Yer ve saat']) {
    await openStep(page, step)
    await again.click()
    await expect(to).toBeFocused()
    await expect(to).toBeInViewport({ ratio: 1 })
    const [remark, bar] = [await page.locator('#window-problem').boundingBox(), await page.getByRole('group', { name: 'Sonraki adım' }).boundingBox()]
    expect(remark.y + remark.height).toBeLessThanOrEqual(bar.y)
  }
  expect(posts).toBe(0)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
})

test('uyan saat yoksa nedeni söylenir ve aralık tek dokunuşla genişler', async ({ page }) => {
  await acceptConsent(page)
  const windows = [], note = "Ayşe için bu saatlerde tarifede uygun sefer bulunamadı; süresi Google'dan alındı ve saate göre değişmez."
  await page.route('**/api/recommendations', async route => {
    windows.push(route.request().postDataJSON().time_window)
    const response = await route.fetch(), json = await response.json()
    await route.fulfill({ json: windows.length > 1 ? json : { ...json, recommendations: [], warnings: [note, '14:00–19:00 arasında Herkes için aynı saatte uyan toplu taşıma seferi bulunamadı. Başka bir saat aralığı veya ulaşım biçimi deneyin.'] } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  const empty = page.locator('.empty-results')
  await expect(empty.getByRole('listitem')).toHaveText([/toplu taşıma seferi bulunamadı/])
  // A note about the data is not the reason; it stays below.
  await expect(page.getByRole('region', { name: 'Sonuç notları' })).toContainText(note)
  await expect(empty.getByRole('button')).toHaveText(['Saat aralığını genişlet', 'Gün veya ulaşım seç', 'Mekân türünü değiştir'])
  await empty.getByRole('button', { name: 'Saat aralığını genişlet' }).click()
  await expect(cards(page)).toHaveCount(3)
  expect(windows[1]).toMatchObject({ start: '10:00', end: '22:00', step_minutes: 60 })
  await openStep(page, 'Yer ve saat')
  await expect(page.getByLabel('En geç')).toHaveValue('22:00')
})

test('saatleri yeniden sıralayamayan sunucuda saat değişikliği yeni arama ister ve istekte saat aralığı gönderilmez', async ({ page }) => {
  await acceptConsent(page)
  const config = await (await page.request.get('/api/runtime-config')).json()
  delete config.capabilities.time_window_rerank_v1; delete config.transit_cities
  await page.route('**/api/runtime-config', route => route.fulfill({ json: config }))
  let last
  page.on('request', r => { if (r.url().endsWith('/recommendations')) last = r.postDataJSON() })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  await expect(cards(page)).toHaveCount(3)
  expect(last).not.toHaveProperty('time_window')
  await openStep(page, 'Yer ve saat')
  await page.getByLabel('En erken').fill('16:00')
  await expect(cards(page)).toHaveCount(0)
})

test('sefer verisi olan şehirler sunucudan gelir; deney öncelikleri de gönderir', async ({ page }) => {
  await acceptConsent(page)
  const config = await (await page.request.get('/api/runtime-config')).json()
  config.transit_cities = { izmir: { name: 'İzmir', available: true }, konya: { name: 'Konya', available: true }, kocaeli: { name: 'Kocaeli', available: false } }
  await page.route('**/api/runtime-config', route => route.fulfill({ json: config }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await unfold(page.locator('.meeting-time'), 'Nasıl çalışır?')
  await expect(page.locator('.meeting-time').getByText('İzmir, Konya.')).toBeVisible()
  await expect(page.locator('.meeting-time')).not.toContainText('Kocaeli')
  let sent
  page.on('request', r => { if (r.url().includes('/experiments')) sent = r.postDataJSON() })
  await find(page)
  await expect(cards(page)).toHaveCount(3)
  await unfold(page, 'Araştırma ayrıntıları')
  await page.getByRole('button', { name: 'Model detayı' }).click()
  // The printed formula must give the printed score.
  const formula = await page.locator('.model-view code').nth(1).textContent()
  const [sum, score] = formula.split('≈').map(part => part.replaceAll(',', '.').replaceAll('×', '*').trim())
  expect(Math.abs(Function(`return ${sum}`)() - Number(score))).toBeLessThan(0.02)
  await page.getByRole('button', { name: 'Deney' }).click()
  await expect.poll(() => sent?.mobility).toEqual({ fairness: 30, carbon: 0, avoid_crowds: false })
  await page.getByRole('button', { name: 'Karşılaştır', exact: true }).click()
  await expect(page.getByText(/Sonuç yalnızca bu aramayı anlatır/)).toBeVisible()
})

test('biri çok önemli olunca diğeri en fazla önemli kalır', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await openStep(page, 'Öncelikler')
  const fair = page.getByRole('group', { name: 'Herkese adil yol süresi' }), green = page.getByRole('group', { name: 'Düşük karbon' })
  await expect(fair.getByRole('button', { name: 'Önemli', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await fair.getByRole('button', { name: 'Çok önemli' }).click()
  await green.getByRole('button', { name: 'Çok önemli' }).click()
  await expect(green.getByRole('button', { name: 'Çok önemli' })).toHaveAttribute('aria-pressed', 'true')
  await expect(fair.getByRole('button', { name: 'Önemli', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('boş sonuçta yalnızca işe yarayan düğmeler sunulur', async ({ page }) => {
  await acceptConsent(page)
  let warnings = ['14:00–19:00 arasındaki saatlere yetişmek için yola çıkma zamanı geçti. Daha geç bir saat aralığı veya başka bir gün seçin.', '3 mekân en az 4.5 puan koşuluna uymadı.']
  let broken = false
  await page.route('**/api/recommendations', async route => {
    if (broken) return route.fulfill({ status: 500, json: { detail: 'Sıralama şu anda yapılamadı.' } })
    const response = await route.fetch(), json = await response.json()
    await route.fulfill({ json: { ...json, recommendations: [], warnings } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  const buttons = page.locator('.empty-results').getByRole('button')
  await expect(buttons).toHaveText(['Saat aralığını genişlet', 'Gün veya ulaşım seç', 'Mekân türünü değiştir'])
  // The pressed button is locked while it works, so the bar with its message takes the focus.
  broken = true
  await buttons.filter({ hasText: 'Saat aralığını genişlet' }).click()
  const bar = page.getByRole('group', { name: 'Sonraki adım' })
  await expect(bar.getByRole('alert')).toContainText('Sıralama şu anda yapılamadı.')
  await expect(bar).toBeFocused()
  broken = false
  // A wider window cannot give a venue a step-free entrance.
  warnings = ["4 mekânın basamaksız girişi Google'da doğrulanmıyor."]
  await page.getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(buttons).toHaveText(['Mekân türünü değiştir'])
})
