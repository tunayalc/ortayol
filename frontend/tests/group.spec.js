import { readFileSync } from 'node:fs'
import { test, expect, acceptConsent, find, openStep, openWish, unfold } from './helpers.js'

// The page asks for news by itself every 20 seconds and whenever it is looked at again.
const lookAgain = target => target.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

/** The room lives in the second step, where the people are. */
async function openPeople(page) {
  await page.goto('/')
  await openStep(page, 'Kişiler')
}
async function createRoom(page, name) {
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  await page.getByLabel('Oda adı', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Odayı kur', exact: true }).click()
  await expect(page.getByRole('heading', { name, exact: true })).toBeFocused()
  return page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()
}
async function choosePoint(guest, point) {
  await guest.getByLabel('Başlangıç noktanız', { exact: true }).fill(point)
  await guest.getByRole('button', { name: 'Ara', exact: true }).click()
  await guest.getByRole('list', { name: 'Yer arama sonuçları' }).getByRole('button').first().click()
}
async function joinRoom(browser, link, name, point, { stepFree = false } = {}) {
  const guest = await browser.newPage()
  await acceptConsent(guest)
  await guest.goto(link)
  await guest.getByLabel('Adınız', { exact: true }).fill(name)
  await guest.getByRole('button', { name: 'Odaya katıl' }).click()
  // The form that was used is gone; the next thing to do has the focus.
  const own = guest.getByRole('group', { name: 'Başlangıç noktam', exact: true })
  await expect(own).toBeFocused()
  await choosePoint(guest, point)
  if (stepFree) await guest.getByRole('checkbox', { name: /Basamaksız erişime ihtiyacım var/ }).check()
  await guest.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
  await expect(guest.getByText(/Başlangıç noktanız kaydedildi/)).toBeVisible()
  await expect(own).toBeFocused()
  return guest
}
/** After a reload the form begins again, so the host of an open room names the city before the search. */
async function nameCity(page) {
  await openStep(page, 'Yer ve saat')
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('')
  await page.getByLabel('Şehir', { exact: true }).fill('Ankara')
}
const everyoneReady = (page, count) => expect(page.getByText(`Konum ekleyen: ${count}`)).toBeVisible({ timeout: 10_000 })
const settings = page => unfold(page, 'Oda ayarları')
const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

// A room as the server describes it, for what the host's page does with it.
const preparedRoom = (more = {}) => ({ room: true, name: 'Aile', saved: false, join: 'j'.repeat(43), capacity: 8, revision: 2, step_free: false, decision: null, choices: [], expires_in: 7000,
  seats: [{ id: 'a', name: 'Ali', ready: true, travel_mode: null, managed: false }, { id: 'b', name: 'Ece', ready: true, travel_mode: null, managed: false }], ...more })
async function serveRoom(page, current) {
  await page.route('**/api/groups/mine', route => route.fulfill({ json: current() }))
  await page.route('**/api/groups/locations', route => route.fulfill({ json: [
    { id: 'a', lat: 39.92, lng: 32.85, label: 'Ali', travel_mode: null }, { id: 'b', lat: 39.93, lng: 32.86, label: 'Ece', travel_mode: null }] }))
}

test('oda: herkes kendi adı ve yeriyle katılır, yönetici yalnızca ağırlık seçer, oylama, kaydetme', async ({ page, browser }) => {
  await acceptConsent(page)
  let routes = 0, scenario
  page.on('request', r => { if (r.url().endsWith('/routes/matrix')) routes++; if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') scenario = r.postDataJSON() })
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  await page.getByLabel('Oda adı', { exact: true }).fill('Cuma ekibi')
  await page.getByRole('button', { name: 'Odayı kur', exact: true }).click()
  await expect(page.getByText('Henüz kimse katılmadı. Bağlantıyı paylaşın.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/)
  const link = await page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()
  expect(link).toMatch(/#oda=[A-Za-z0-9_-]{43}$/)

  const guests = []
  try {
    // Guest 1 searches by text (a coordinate works without a Google key in tests).
    const first = await browser.newPage(); guests.push(first); await acceptConsent(first)
    await first.goto(link)
    await first.getByLabel('Adınız', { exact: true }).fill('Ayşe')
    await first.getByRole('button', { name: 'Odaya katıl' }).click()
    await expect(first.getByText('Cuma ekibi · Ayşe')).toBeVisible()
    // The only checkbox asks about step-free access and is not ticked for anybody.
    await expect(first.getByRole('checkbox')).toHaveCount(1)
    await expect(first.getByRole('checkbox', { name: /Basamaksız erişime ihtiyacım var/ })).not.toBeChecked()
    await expect(first.getByRole('button', { name: 'Başlangıç noktamı kaydet' })).toBeDisabled()
    await first.getByLabel('Başlangıç noktanız', { exact: true }).fill('39.92,32.85')
    await first.getByRole('button', { name: 'Ara', exact: true }).click()
    await first.getByRole('list', { name: 'Yer arama sonuçları' }).getByRole('button').first().click()
    await first.getByLabel('Nasıl geleceksiniz?').selectOption('transit')
    await first.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
    await expect(first.getByText(/Başlangıç noktanız kaydedildi \(Toplu taşıma\)/)).toBeVisible()

    // Guest 2 uses the device location.
    const context = await browser.newContext({ geolocation: { latitude: 39.93, longitude: 32.86 }, permissions: ['geolocation'] })
    const second = await context.newPage(); guests.push(second); await acceptConsent(second)
    await second.goto(link)
    await second.getByLabel('Adınız', { exact: true }).fill('Burak')
    await second.getByRole('button', { name: 'Odaya katıl' }).click()
    await second.getByRole('button', { name: 'Konumum', exact: true }).click()
    await expect(second.getByText('Seçilen: Bulunduğum konum')).toBeVisible()
    await second.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
    await expect(second.getByText(/Başlangıç noktanız kaydedildi/)).toBeVisible()
    // Reloading keeps the seat; no second join is needed.
    await second.reload()
    await expect(second.getByText('Cuma ekibi · Burak')).toBeVisible()

    await expect(page.getByText('Katılanlar (2/8) · Konum ekleyen: 2')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('Konum eklendi · Toplu taşıma')).toBeVisible()
    // Burak left the choice to the host: the row says what that means in the search.
    await expect(page.getByText('Konum eklendi · Varsayılan (Araç)')).toBeVisible()
    // The host does not type names or places; only the weights are theirs.
    await expect(page.getByLabel('Yer adı, link veya koordinat', { exact: true })).toHaveCount(0)
    await page.getByLabel('Ayşe ağırlığı').selectOption('2')
    await expect(page.getByLabel('Burak ağırlığı')).toHaveValue('1')
    expect(routes).toBe(0)
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    expect(scenario.participant_locations.map(p => [p.label, p.value, p.delta_weight, p.travel_mode])).toEqual([
      ['Ayşe', '39.92,32.85', 2, 'transit'], ['Burak', '39.93,32.86', 1, null]])
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeFocused()
    await expect(first.getByRole('button', { name: /için oy ver/ })).toHaveCount(0)
    await lookAgain(first)
    await first.getByRole('button', { name: /için oy ver/ }).first().click()
    await expect(first.getByRole('button', { pressed: true })).toHaveCount(1)
    await expect(first.getByText(/Yolunuz yaklaşık \d+ dk/).first()).toBeVisible()
    expect(routes).toBe(1)

    // The host sees the vote and announces the decision; it is the main thing on every member's page.
    await expect(page.locator('.choice-votes', { hasText: '1 oy' })).toHaveCount(1, { timeout: 10_000 })
    const place = await page.locator('.recommendation-card h3').first().textContent()
    await page.getByRole('button', { name: `Kararı açıkla: ${place}` }).click()
    await expect(page.getByRole('region', { name: 'Grubun kararı' }).getByRole('heading', { name: place })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Grubun kararı' })).toBeFocused()
    await lookAgain(second)
    const decision = second.getByRole('region', { name: 'Grubun kararı' })
    await expect(decision.getByRole('heading', { name: place })).toBeVisible()
    await expect(decision.getByRole('link', { name: `${place} için yol tarifi` })).toHaveAttribute('href', /^https:\/\//)
    await expect(second.getByRole('button', { name: /için oy ver/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Kararı geri al' }).click()
    await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeVisible()
    await second.getByRole('button', { name: 'Durumu yenile' }).click()
    await expect(second.getByRole('button', { name: /için oy ver/ })).toHaveCount(3)

    // Save the room, end the meeting, reopen it from the saved list.
    await openStep(page, 'Kişiler')
    await settings(page)
    await page.getByLabel('Sık buluşuyorsanız odayı kaydedin').fill('Cuma ekibi')
    await page.getByRole('button', { name: 'Odayı kaydet' }).click()
    await expect(page.getByText('Kayıtlı', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
    await expect(page.getByRole('heading', { name: 'Kayıtlı odalarım' })).toBeVisible()
    await page.getByRole('button', { name: 'Aç', exact: true }).click()
    await expect(page.getByText('Katılanlar (2/8) · Konum ekleyen: 0')).toBeVisible()
    expect(await page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()).toBe(link)
    await first.reload()
    await expect(first.getByText('Cuma ekibi · Ayşe')).toBeVisible()
    await expect(first.getByRole('button', { name: 'Başlangıç noktamı kaydet' })).toBeVisible()

    page.once('dialog', dialog => dialog.accept())
    await settings(page)
    await page.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
    await page.getByRole('button', { name: 'Cuma ekibi kaydını sil' }).click()
    await expect(page.getByText('Oda kaydı silindi.')).toBeVisible()
    await first.getByRole('button', { name: 'Durumu yenile' }).click()
    await expect(first.getByRole('button', { name: 'Odaya katıl' })).toBeVisible()
  } finally { for (const g of guests) await g.close() }
})

test('kişi satırında yer adıyla arama sonucu seçilir', async ({ page }) => {
  await acceptConsent(page)
  await page.route('**/api/locations/search', route => route.fulfill({ json: [
    { name: 'Mogan Gölü', address: 'Gölbaşı/Ankara', lat: 39.773, lng: 32.79 },
    { name: 'Mogan Parkı', address: 'Gölbaşı/Ankara', lat: 39.78, lng: 32.8 },
  ] }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const field = page.getByLabel('Yer adı, link veya koordinat', { exact: true }).first()
  await field.fill('Mogan Gölü')
  await field.press('Enter')
  const hits = page.getByRole('list', { name: 'Yer arama sonuçları' })
  await expect(hits).toBeVisible()
  // What a search had to say goes away as soon as the text is another one.
  await page.route('**/api/locations/search', route => route.fulfill({ status: 503, json: { detail: 'Yer arama şu anda kullanılamıyor. Bağlantı veya koordinat girebilirsiniz.' } }), { times: 1 })
  await field.press('Enter')
  await expect(page.getByText(/Yer arama şu anda kullanılamıyor/)).toBeVisible()
  await field.fill('39.92,32.85')
  await expect(page.getByText(/Yer arama şu anda kullanılamıyor/)).toHaveCount(0)
  await field.fill('Mogan Gölü')
  await field.press('Enter')
  await expect(hits).toBeVisible()
  const [found, bar] = [await hits.boundingBox(), await page.getByRole('group', { name: 'Sonraki adım' }).boundingBox()]
  expect(found.y + found.height).toBeLessThanOrEqual(bar.y)
  await page.getByRole('button', { name: /Mogan Gölü/ }).click()
  // The row keeps the name that was chosen; the point behind it is what the search gets.
  await expect(field).toHaveValue('Mogan Gölü, Gölbaşı/Ankara')
  await expect(page.getByRole('list', { name: 'Yer arama sonuçları' })).toHaveCount(0)
  await expect(page.locator('.participant-row').first().getByRole('button', { name: 'Ara', exact: true })).toBeFocused()
  let sent
  page.on('request', r => { if (r.url().endsWith('/api/locations/parse')) sent = r.postDataJSON() })
  const fields = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  await fields.nth(1).fill('39.93,32.86'); await fields.nth(2).fill('39.94,32.87')
  await find(page)
  await expect.poll(() => sent?.items.map(item => item.value)).toEqual(['39.773,32.79', '39.93,32.86', '39.94,32.87'])
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await openStep(page, 'Kişiler')
  await expect(page.getByText('Google Maps', { exact: true })).toHaveCount(0)
  // Only the first person can be the one at this device; the others have no "Konumum".
  await expect(page.getByRole('button', { name: 'Konumum', exact: true })).toHaveCount(1)
})

test('oda: yönetici bağlantıyı açmayacak birini ekler, konumunu girer; kayıtta yalnızca adı kalır', async ({ page, browser }) => {
  await acceptConsent(page)
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  await page.getByLabel('Oda adı', { exact: true }).fill('Aile')
  await page.getByRole('button', { name: 'Odayı kur', exact: true }).click()
  const link = await page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()
  const guest = await browser.newPage()
  try {
    await acceptConsent(guest)
    await guest.goto(link)
    await guest.getByLabel('Adınız', { exact: true }).fill('Ayşe')
    await guest.getByRole('button', { name: 'Odaya katıl' }).click()
    await guest.getByLabel('Başlangıç noktanız', { exact: true }).fill('39.92,32.85')
    await guest.getByRole('button', { name: 'Ara', exact: true }).click()
    await guest.getByRole('list', { name: 'Yer arama sonuçları' }).getByRole('button').first().click()
    await guest.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
    await expect(guest.getByText(/Başlangıç noktanız kaydedildi/)).toBeVisible()

    await unfold(page, 'Bağlantıyı açmayacak birini ekleyin')
    await page.getByLabel('Adı', { exact: true }).fill('Babaanne')
    await page.getByRole('button', { name: 'Kişi ekle' }).click()
    await expect(page.getByText('Siz eklediniz')).toBeVisible()
    // The host types the added person's point; their own device location is never offered for it.
    const field = page.getByLabel('Babaanne nereden gelecek?', { exact: true })
    await expect(page.locator('.room-member-place').getByRole('button', { name: 'Konumum', exact: true })).toHaveCount(0)
    await field.fill('39.80,32.80')
    await page.locator('.room-member-place').getByRole('button', { name: 'Ara', exact: true }).click()
    await page.getByRole('list', { name: 'Yer arama sonuçları' }).getByRole('button').first().click()
    await expect(page.getByText('Katılanlar (2/8) · Konum ekleyen: 2')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByLabel('Babaanne ağırlığı')).toBeVisible()

    await settings(page)
    await page.getByLabel('Sık buluşuyorsanız odayı kaydedin').fill('Aile')
    await page.getByRole('button', { name: 'Odayı kaydet' }).click()
    await page.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
    await page.getByRole('button', { name: 'Aç', exact: true }).click()
    // Next meeting: both names are back, no points; Babaanne's point is entered again.
    await expect(page.getByText('Katılanlar (2/8) · Konum ekleyen: 0')).toBeVisible()
    await expect(page.getByLabel('Babaanne nereden gelecek?', { exact: true })).toBeVisible()
  } finally { await guest.close() }
})

test('oda: başlangıç noktası değişince arama yeni noktayla yapılır; sonuç varken yalnızca kimin değiştirdiği söylenir', async ({ page, browser }) => {
  await acceptConsent(page)
  const sent = []
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') sent.push(r.postDataJSON().participant_locations.map(p => p.value)) })
  const link = await createRoom(page, 'Cuma ekibi')
  const first = await joinRoom(browser, link, 'Ayşe', '39.92,32.85'), second = await joinRoom(browser, link, 'Burak', '39.93,32.86')
  try {
    await everyoneReady(page, 2)
    await page.getByLabel('Ayşe ağırlığı').selectOption('2')
    // Same name, same transport, another place: before a search it is taken over silently.
    await first.getByRole('button', { name: 'Başlangıç noktamı değiştir' }).click()
    await choosePoint(first, '39.80,32.70')
    const synced = page.waitForResponse(r => r.url().endsWith('/api/groups/locations'))
    await first.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
    await synced
    await expect(page.getByLabel('Ayşe ağırlığı')).toHaveValue('2')
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    expect(sent).toEqual([['39.8,32.7', '39.93,32.86']])

    await second.getByRole('button', { name: 'Başlangıç noktamı değiştir' }).click()
    await choosePoint(second, '39.99,32.75')
    await second.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
    const third = await joinRoom(browser, link, 'Zeynep', '39.95,32.80')
    await third.close()
    const notice = page.locator('.room-outdated')
    await expect(notice.getByText('Burak kişisinin başlangıç noktası değişti.')).toBeVisible({ timeout: 10_000 })
    await expect(notice.getByText('Odaya yeni kişi katıldı: Zeynep.')).toBeVisible({ timeout: 10_000 })
    await expect(notice).toBeInViewport()
    expect(await page.locator('main').innerText()).not.toMatch(/39[.,]9|32[.,]7/)
    // The same news stands beside the list of members, once.
    await openStep(page, 'Kişiler')
    await expect(notice).toHaveCount(1)
    await expect(notice).toBeVisible()
    expect(await page.locator('.room-panel').innerText()).not.toMatch(/39[.,]9|32[.,]7/)
    // Results stay until the host decides; a vote about outdated results is not offered.
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toHaveCount(0)
    await notice.getByRole('button', { name: 'Konumları güncelle' }).click()
    await expect(notice).toHaveCount(0)
    await expect(page.locator('.recommendation-card')).toHaveCount(0)
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    expect(sent[1]).toEqual(['39.8,32.7', '39.99,32.75', '39.95,32.8'])
    await openStep(page, 'Kişiler')
    await expect(page.getByLabel('Ayşe ağırlığı')).toHaveValue('2')
  } finally { await first.close(); await second.close() }
})

test('kişi satırında geç gelen cevap yeni yazılanın altına yazılmaz; silinen yazıyla sonuçlar da gider', async ({ page }) => {
  await acceptConsent(page)
  let release, reply = []
  await page.route('**/api/locations/search', async route => { const json = reply; await new Promise(resolve => { release = resolve }); await route.fulfill({ json }) })
  await openPeople(page)
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const row = page.locator('.participant-row').first(), field = row.getByLabel('Yer adı, link veya koordinat', { exact: true })
  const hits = row.getByRole('list', { name: 'Yer arama sonuçları' }), answer = async () => { await expect.poll(() => Boolean(release)).toBe(true); release(); release = null }
  await field.fill('Mogan'); await field.press('Enter')
  await field.fill('39.92,32.85')
  await answer()
  await page.waitForTimeout(300)
  await expect(row.getByText(/Sonuç bulunamadı/)).toHaveCount(0)
  // The next search can begin before the old answer is there.
  reply = [{ name: 'Mogan Gölü', address: 'Gölbaşı/Ankara', lat: 39.773, lng: 32.79 }]
  await field.fill('Mogan'); await field.press('Enter')
  await expect.poll(() => Boolean(release)).toBe(true)
  const old = release; release = null
  reply = [{ name: 'Kızılay', address: 'Çankaya/Ankara', lat: 39.92, lng: 32.85 }]
  await field.fill('Kızılay'); await field.press('Enter')
  await expect.poll(() => Boolean(release)).toBe(true)
  old()
  await page.waitForTimeout(300)
  await expect(hits).toHaveCount(0)
  await answer()
  await expect(hits.getByRole('button')).toHaveText(['KızılayÇankaya/Ankara'])
  await field.fill('')
  await expect(hits).toHaveCount(0)
})

test('kişi satırında seçilen yer, geç gelen cihaz konumuyla değişmez', async ({ page }) => {
  await acceptConsent(page)
  await page.addInitScript(() => { navigator.geolocation.getCurrentPosition = done => { window.arrive = () => done({ coords: { latitude: 41, longitude: 29, accuracy: 10 } }) } })
  await page.route('**/api/locations/search', route => route.fulfill({ json: [{ name: 'Kızılay', address: 'Çankaya/Ankara', lat: 39.92, lng: 32.85 }] }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const row = page.locator('.participant-row').first(), field = row.getByLabel('Yer adı, link veya koordinat', { exact: true })
  await field.fill('Kızılay'); await field.press('Enter')
  await expect(row.getByRole('list', { name: 'Yer arama sonuçları' })).toBeVisible()
  await row.getByRole('button', { name: 'Konumum' }).click()
  await expect.poll(() => page.evaluate(() => Boolean(window.arrive))).toBe(true)
  await row.getByRole('button', { name: /^Kızılay/ }).click()
  await page.evaluate(() => window.arrive())
  await page.waitForTimeout(300)
  await expect(field).toHaveValue('Kızılay, Çankaya/Ankara')
  await expect(row.getByRole('button', { name: 'Konumum' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('oda: boşluksuz uzun üye adı ağırlığın üstüne binmez', async ({ page }) => {
  await acceptConsent(page)
  const name = 'Muhammedabdurrahmanoğlugillerdenbirkişi1'
  await serveRoom(page, () => preparedRoom({ name, seats: [{ id: 'a', name, ready: true, travel_mode: 'transit', managed: false }, { id: 'b', name: 'Ece', ready: false, travel_mode: null, managed: false }] }))
  await page.route('**/api/groups/locations', route => route.fulfill({ json: [{ id: 'a', lat: 39.92, lng: 32.85, label: name, travel_mode: 'transit' }] }))
  await openPeople(page)
  for (const width of [320, 390, page.viewportSize().width]) {
    await page.setViewportSize({ width, height: 800 })
    const member = page.locator('.room-member').first(), words = member.locator('strong')
    await expect(words).toHaveText(name)
    const [text, out] = [await words.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect().right }), await member.getByRole('button').boundingBox()]
    expect(text, `${width}`).toBeLessThanOrEqual(out.x)
    expect(await sideways(page), `${width}`).toBeLessThanOrEqual(0)
  }
})

test('oda: arama silinince ve oylamadan sonra yeniden arayınca oda, kişiler ve bağlantı kalır', async ({ page, browser }) => {
  await acceptConsent(page)
  page.on('dialog', dialog => dialog.accept())
  const link = await createRoom(page, 'Cuma ekibi')
  const guests = [await joinRoom(browser, link, 'Ayşe', '39.92,32.85'), await joinRoom(browser, link, 'Burak', '39.93,32.86')]
  try {
    await everyoneReady(page, 2)
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    await page.getByRole('button', { name: 'Aramayı sil' }).click()
    await expect(page.locator('.recommendation-card')).toHaveCount(0)
    await openStep(page, 'Kişiler')
    await expect(page.getByLabel('Ayşe ağırlığı')).toBeVisible()
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeVisible()
    await page.getByRole('button', { name: 'Aramayı sil' }).click()
    await expect(page.getByRole('heading', { name: 'Grup oyları' })).toHaveCount(0)
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toBeVisible()
    expect(await page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()).toBe(link)
    await lookAgain(guests[0])
    await expect(guests[0].getByText(/Başlangıç noktanız kaydedildi/)).toBeVisible()
  } finally { for (const g of guests) await g.close() }
})

test('oda: basamaksız erişim ihtiyacı adsız iletilir; tek sonuç oylamasız karar olarak açıklanır', async ({ page, browser }) => {
  await acceptConsent(page)
  await page.route('**/api/recommendations', async route => {
    const response = await route.fetch(), json = await response.json()
    await route.fulfill({ response, json: { ...json, recommendations: json.recommendations.slice(0, 1) } })
  })
  let accessible
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') accessible = r.postDataJSON().accessible })
  const link = await createRoom(page, 'Aile')
  const guests = [await joinRoom(browser, link, 'Ayşe', '39.92,32.85', { stepFree: true }), await joinRoom(browser, link, 'Burak', '39.93,32.86')]
  try {
    await expect(guests[0].getByText('Basamaksız erişim ihtiyacınız iletildi.')).toBeVisible()
    await expect(guests[0].getByText(/Konumunuz saat \d\d:\d\d'(de|da|te|ta) silinir\./)).toBeVisible()
    await everyoneReady(page, 2)
    await expect(page.getByText('Grupta basamaksız erişim ihtiyacı var.')).toBeVisible()
    await expect(page.locator('.room-member', { hasText: 'Ayşe' })).not.toContainText(/basamaksız/i)
    await expect(guests[1].locator('body')).not.toContainText('ihtiyacınız iletildi')
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(1)
    expect(accessible).toBe(true)
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toHaveCount(0)
    await page.getByRole('button', { name: /^Kararı açıkla: / }).click()
    await expect(page.getByRole('region', { name: 'Grubun kararı' })).toBeVisible()
    await lookAgain(guests[1])
    await expect(guests[1].getByRole('region', { name: 'Grubun kararı' })).toBeVisible()
    await page.getByRole('button', { name: 'Kararı geri al' }).click()
    await expect(page.getByRole('region', { name: 'Grubun kararı' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Kararı açıkla: / })).toBeVisible()
  } finally { for (const g of guests) await g.close() }
})

test('oda: karar yeni aramada, ayrılan ve sonradan gelenle kalır; yeni sonuçla değiştirilebilir', async ({ page, browser }) => {
  await acceptConsent(page)
  const link = await createRoom(page, 'Cuma ekibi')
  const guests = [await joinRoom(browser, link, 'Ayşe', '39.92,32.85'), await joinRoom(browser, link, 'Burak', '39.93,32.86')]
  const [ayse, burak] = guests, decisionOf = target => target.getByRole('region', { name: 'Grubun kararı' }).getByRole('heading')
  try {
    await everyoneReady(page, 2)
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    // The vote stands above the results it is about; nobody goes back to the room for it.
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toBeInViewport()
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    const first = await page.locator('.recommendation-card h3').first().textContent()
    await page.getByRole('button', { name: `Kararı açıkla: ${first}` }).click()
    await expect(decisionOf(page)).toHaveText(first)
    await expect(page.getByText('Yeni sonuçlardan birini seç')).toHaveCount(0)

    // Another kind of place: a new search, the decision stays until the host replaces it.
    await openStep(page, 'Yer ve saat')
    const types = page.getByRole('group', { name: 'Mekân türü' })
    await types.getByRole('button', { name: 'Park', exact: true }).click()
    await types.getByRole('button', { name: 'Kafe', exact: true }).click()
    await expect(types.getByRole('button', { pressed: true })).toHaveText(['Park'])
    await expect(page.locator('.recommendation-card')).toHaveCount(0)
    await page.route('**/api/recommendations', async route => {
      const response = await route.fetch(), json = await response.json()
      for (const item of json.recommendations) item.meeting_time = 'Pazar 10 Ocak, 15:00'
      await route.fulfill({ response, json })
    })
    await find(page)
    await expect(page.locator('.recommendation-card')).toHaveCount(3)
    await expect(decisionOf(page)).toHaveText(first)
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toHaveCount(0)
    const late = await browser.newPage(); guests.push(late); await acceptConsent(late)
    await late.goto(link)
    await late.getByLabel('Adınız', { exact: true }).fill('Zeynep')
    await late.getByRole('button', { name: 'Odaya katıl' }).click()
    await expect(decisionOf(late)).toHaveText(first)

    await page.getByText('Yeni sonuçlardan birini seç').click()
    const change = page.getByRole('button', { name: /^Kararı değiştir: / }).last()
    const next = (await change.getAttribute('aria-label')).replace('Kararı değiştir: ', '')
    expect(next).not.toBe(first)
    await change.click()
    await expect(decisionOf(page)).toHaveText(next)
    await lookAgain(burak)
    await expect(decisionOf(burak)).toHaveText(next)

    await burak.getByText('Katılımım', { exact: true }).click()
    await burak.getByRole('button', { name: 'Konumumu geri çek' }).click()
    await lookAgain(ayse)
    await expect(decisionOf(ayse)).toHaveText(next)
    await expect(page.getByText('Odada konumunu ekleyen en az iki kişi kalmadı.')).toBeVisible({ timeout: 10_000 })
    await expect(decisionOf(page)).toHaveText(next)
  } finally { for (const g of guests) await g.close() }
})

test('oda: gruba uymayan sonuç oylamaya açılamaz; tek dokunuşla yeniden aranır', async ({ page, browser }) => {
  await acceptConsent(page)
  let refuse = true, searches = 0
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') searches++ })
  await page.route('**/api/groups/ballot', route => refuse ? route.fulfill({ status: 409, json: { detail: 'Bu sonuçlar gruptaki güncel başlangıç noktalarına veya ulaşım seçimlerine ait değil. Yeniden arayın.' } }) : route.continue())
  const link = await createRoom(page, 'Cuma ekibi')
  const guests = [await joinRoom(browser, link, 'Ayşe', '39.92,32.85'), await joinRoom(browser, link, 'Burak', '39.93,32.86')]
  try {
    await everyoneReady(page, 2)
    await find(page)
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    await expect(page.getByRole('alert')).toContainText('Bu sonuçlar grubun güncel başlangıç noktalarına veya ulaşım seçimlerine ait değil.')
    await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toHaveCount(0)
    refuse = false
    await page.getByRole('button', { name: 'Güncel bilgilerle yeniden ara' }).click()
    await expect.poll(() => searches).toBe(2)
    await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
    await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeVisible()
  } finally { for (const g of guests) await g.close() }
})

test('oda: oylama sürerken veya karardan sonra önerilen saat değişirse oda da yeni saati alır', async ({ page, browser }) => {
  await acceptConsent(page)
  const at = { time: 'Cumartesi 16:00' }, calls = []
  let room = preparedRoom()
  const known = {}
  await page.route('**/api/recommendations', async route => {
    const response = await route.fetch(), json = await response.json()
    for (const item of json.recommendations) { item.meeting_time = at.time; known[item.candidate.id] = { id: item.candidate.id, name: item.candidate.name, provider: 'x', attributions: [], votes: 0 } }
    await route.fulfill({ response, json })
  })
  await serveRoom(page, () => room)
  // As the server does it: announcing a result takes the time that is on the screen, in one call.
  await page.route('**/api/groups/ballot', route => { const { candidates } = route.request().postDataJSON(); calls.push('ballot'); room = { ...room, choices: candidates.map(id => ({ ...known[id], meeting_time: at.time })) }; return route.fulfill({ json: room }) })
  await page.route('**/api/groups/decide', route => { const { candidate_id: id, scenario_id: search } = route.request().postDataJSON(); calls.push(id ? 'decide' : 'undo')
    room = { ...room, decision: id, choices: id ? room.choices.map(c => search && c.id === id ? { ...c, meeting_time: at.time } : c) : [] }; return route.fulfill({ json: room }) })
  await openPeople(page)
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  await nameCity(page)
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await find(page)
  await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
  // Every choice is one of the results, so each place stands on the page once, with its time and its votes.
  const card = page.locator('.recommendation-card')
  await expect(card.locator('.choice-votes')).toHaveText(['0 oy', '0 oy', '0 oy'])
  await expect(card.first().locator('.card-time')).toContainText('Cumartesi 16:00')
  await expect(page.locator('.room-vote .choice')).toHaveCount(0)
  const rerank = async (hour, time) => { at.time = time; await openStep(page, 'Yer ve saat'); await page.getByLabel('En erken').fill(hour); await page.getByRole('button', { name: 'Sonuçları güncelle' }).click(); await expect(page.locator('.card-time').first()).toContainText(time) }
  await rerank('17:00', 'Cumartesi 17:00')
  // The vote is about other hours than the cards now, so it is listed by itself.
  await expect(page.locator('.room-vote .choice-time')).toHaveText(['Cumartesi 16:00', 'Cumartesi 16:00', 'Cumartesi 16:00'])
  await expect(card.locator('.choice-votes')).toHaveCount(0)
  await page.getByRole('button', { name: 'Oylamadaki saatleri güncelle' }).click()
  await expect(card.locator('.choice-votes')).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'Oylamadaki saatleri güncelle' })).toHaveCount(0)
  await page.getByRole('button', { name: /^Kararı açıkla: / }).first().click()
  const name = await page.locator('.decision h3').textContent()
  await rerank('18:00', 'Cumartesi 18:00')
  await expect(page.locator('.decision .choice-time')).toHaveText('Cumartesi 17:00')
  await page.getByText('Yeni sonuçlardan birini seç').click()
  calls.length = 0
  await page.getByRole('button', { name: `Kararı değiştir: ${name}` }).click()
  await expect(page.locator('.decision .choice-time')).toHaveText('Cumartesi 18:00')
  expect(calls).toEqual(['decide'])
})

test('oda: sahibi süren oylamayı onaylayarak iptal eder; oda ve kişiler kalır', async ({ page }) => {
  await acceptConsent(page)
  const sent = [], choice = (id, name) => ({ id, name, provider: 'x', attributions: [], votes: 1, meeting_time: null })
  let room = preparedRoom({ choices: [choice('a', 'Birinci Kafe'), choice('b', 'İkinci Kafe')] })
  await serveRoom(page, () => room)
  await page.route('**/api/groups/decide', route => { sent.push(route.request().postDataJSON()); room = { ...room, choices: [], decision: null }; return route.fulfill({ json: room }) })
  await openPeople(page)
  let accept = false
  page.on('dialog', dialog => { expect(dialog.message()).toBe('Oylama iptal edilsin mi? Verilen oylar silinir; oda ve kişiler kalır.'); return accept ? dialog.accept() : dialog.dismiss() })
  // After a reload there are no results, but the vote goes on: the room says so and leads to it.
  await page.getByRole('button', { name: 'Oylamayı gör' }).click()
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeFocused()
  await page.getByRole('button', { name: 'Oylamayı iptal et' }).click()
  await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeVisible()
  expect(sent).toEqual([])
  accept = true
  await page.getByRole('button', { name: 'Oylamayı iptal et' }).click()
  await expect(page.getByRole('heading', { name: 'Grup oyları' })).toHaveCount(0)
  await expect(page.getByText('Oylama iptal edildi.')).toBeFocused()
  await openStep(page, 'Kişiler')
  await expect(page.getByRole('button', { name: 'Oylamayı gör' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /^Katılanlar \(2/ })).toBeVisible()
  expect(sent).toEqual([{ candidate_id: null }])
})

test('oda: yeni arama veya aramayı silmek süren oylamayı sormadan bitirmez; karar için sorulmaz', async ({ page }) => {
  await acceptConsent(page)
  const known = {}, calls = [], asked = []
  let room = preparedRoom(), accept = false
  await page.route('**/api/recommendations', async route => {
    const response = await route.fetch(), json = await response.json()
    for (const { candidate: { id, name } } of json.recommendations) known[id] = { id, name, provider: 'x', attributions: [], votes: 1, meeting_time: null }
    await route.fulfill({ response, json })
  })
  await serveRoom(page, () => room)
  await page.route('**/api/groups/ballot', route => { room = { ...room, choices: route.request().postDataJSON().candidates.map(id => known[id]) }; return route.fulfill({ json: room }) })
  await page.route('**/api/groups/decide', route => { room = { ...room, decision: route.request().postDataJSON().candidate_id }; return route.fulfill({ json: room }) })
  page.on('request', r => { if (/\/api\/scenarios(\/|$)/.test(r.url())) calls.push(r.method()) })
  page.on('dialog', dialog => { asked.push(dialog.message()); return accept ? dialog.accept() : dialog.dismiss() })
  const question = 'Bu işlem odadaki oylamayı bitirir; verilen oylar silinir. Devam edilsin mi?'
  await openPeople(page)
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  await nameCity(page)
  await find(page)
  await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
  await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeVisible()
  calls.length = 0
  await page.getByRole('button', { name: 'Aramayı sil' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  // Another kind of place needs a new search; the way back to the vote stays the main button meanwhile.
  await openStep(page, 'Yer ve saat')
  await page.getByRole('group', { name: 'Mekân türü' }).getByRole('button', { name: 'Park', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Oylamayı gör' })).toHaveClass('primary')
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  expect(asked).toEqual([question, question])
  expect(calls).toEqual([])
  await page.getByRole('button', { name: 'Oylamayı gör' }).click()
  await expect(page.locator('.choice-votes')).toHaveText(['1 oy', '1 oy', '1 oy'])
  accept = true
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(asked).toHaveLength(3)
  expect(calls).toEqual(['POST', 'DELETE'])
  // An announced decision outlives the search, so there is nothing to ask.
  await page.getByRole('button', { name: /^Kararı açıkla: / }).first().click()
  await expect(page.getByRole('region', { name: 'Grubun kararı' })).toBeVisible()
  await page.getByRole('button', { name: 'Aramayı sil' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Grubun kararı' })).toBeVisible()
  expect(asked).toHaveLength(3)
})

test('oda: aramadan sonra biri ayrılırsa kalan kişi adımda sayılmaya devam eder', async ({ page }) => {
  await acceptConsent(page)
  let room = preparedRoom()
  await serveRoom(page, () => room)
  await openPeople(page)
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  await nameCity(page)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  room = { ...room, revision: 3, seats: room.seats.slice(0, 1) }
  await lookAgain(page)
  await expect(page.getByLabel('Ece ağırlığı')).toHaveCount(0)
  await page.getByRole('button', { name: 'Aramayı sil' }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: /^Kişiler/ })).toHaveAccessibleName('Kişiler, 1 kişinin yeri belli, 1 kişi')
})

test('oda: açık odaya dönen oda sahibi kaldığı yeri görür: önce kişiler, oylama varsa oylama', async ({ page }) => {
  await acceptConsent(page)
  const choice = (id, name) => ({ id, name, provider: 'x', attributions: [], votes: 2, meeting_time: null })
  let room = preparedRoom()
  await serveRoom(page, () => room)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Kimler geliyor?' })).toBeFocused()
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Nerede, ne yapacaksınız?' })).toBeVisible()
  room = { ...room, choices: [choice('a', 'Birinci Kafe'), choice('b', 'İkinci Kafe')] }
  await page.goto('/destek.html'); await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Önerilen yerler' })).toBeFocused()
  await expect(page.getByRole('heading', { name: 'Grup oyları' })).toBeInViewport()
  await expect(page.locator('.choice-votes')).toHaveText(['2 oy', '2 oy'])
  await expect(page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: /^Öneriler/ })).toHaveAccessibleName(/^Öneriler, oylama sürüyor/)
  await expect(page.getByText('Öneriler burada görünecek')).toHaveCount(0)
})

test('oda: kopyalanan bağlantı düğmenin üstünde söylenir', async ({ page }) => {
  await page.addInitScript(() => {
    window.copied = []
    Object.defineProperty(navigator, 'share', { value: undefined })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { if (window.refuseCopy) throw new Error('no'); window.copied.push(text) } } })
  })
  await acceptConsent(page)
  const link = await createRoom(page, 'Cuma ekibi'), actions = page.locator('.room-share-actions')
  await actions.getByRole('button', { name: 'Kopyala' }).click()
  await expect(actions.getByRole('button', { name: 'Kopyalandı' })).toBeFocused()
  await expect(actions.getByRole('status').filter({ hasText: 'Bağlantı kopyalandı.' })).toHaveCount(1)
  await actions.getByRole('button', { name: 'Paylaş' }).click()
  await expect(actions.getByRole('button', { name: 'Kopyalandı' })).toHaveCount(2)
  expect(await page.evaluate(() => window.copied)).toEqual([link, link])
  await expect(actions.getByRole('button', { name: 'Kopyala', exact: true })).toBeVisible({ timeout: 6000 })
  await page.evaluate(() => { window.refuseCopy = true })
  await actions.getByRole('button', { name: 'Kopyala', exact: true }).click()
  await expect(actions.getByRole('button', { name: 'Kopyalanamadı' })).toBeVisible()
})

test('oda: oda kurulmadan sonraki adımlar odaya götürür; oda sahibi kendi yerini de ekleyebilir', async ({ page }) => {
  await acceptConsent(page)
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  await openStep(page, 'Öncelikler')
  await expect(page.getByText('Önce “Kişiler” adımında odayı kurun.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Kişilere dön' }).click()
  await page.getByLabel('Oda adı', { exact: true }).fill('Aile')
  await page.keyboard.press('Enter')
  const link = await page.getByLabel('Oda bağlantısı', { exact: true }).inputValue()
  const own = page.getByRole('link', { name: 'Kendi yerimi ekle' })
  await expect(own).toHaveAttribute('href', link)
  const popup = page.waitForEvent('popup')
  await own.click()
  const seat = await popup
  await seat.getByLabel('Adınız', { exact: true }).fill('Deniz')
  await seat.getByRole('button', { name: 'Odaya katıl' }).click()
  await expect(seat.getByText('Aile · Deniz')).toBeVisible()
  await seat.close()
  await lookAgain(page)
  await expect(page.locator('.room-member', { hasText: 'Deniz' })).toBeVisible()
  await expect(own).toHaveCount(0)
})

test('oda: arama sunucuda silinmişse oylamaya açarken nedeni söylenir ve yeniden arama önerilir', async ({ page }) => {
  await acceptConsent(page)
  await serveRoom(page, () => preparedRoom())
  await page.route('**/api/groups/ballot', route => route.fulfill({ status: 404, json: { detail: 'Bu arama artık sunucuda yok; süresi dolmuş veya silinmiş olabilir. Yeniden arayın.' } }))
  await openPeople(page)
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  await nameCity(page)
  await find(page)
  await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' }).click()
  await expect(page.getByRole('alert')).toContainText('Bu arama artık sunucuda yok')
  await page.getByRole('button', { name: 'Güncel bilgilerle yeniden ara' }).click()
  await expect(page.getByRole('button', { name: 'Sonuçları odada oylamaya aç' })).toBeVisible()
})

test('oda: plan aktarınca kişiler kalır; oda sahibi basamaksız erişim ayarını yine de kapatabilir', async ({ page }) => {
  await acceptConsent(page)
  const sent = []
  page.on('request', r => { if (r.url().endsWith('/api/scenarios') && r.method() === 'POST') sent.push(r.postDataJSON()) })
  await serveRoom(page, () => preparedRoom({ step_free: true }))
  await openPeople(page)
  await expect(page.getByLabel('Ali ağırlığı')).toBeVisible()
  const access = page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })
  await expect(access).toBeChecked()
  await page.getByRole('navigation', { name: 'Ortayol bölümleri' }).getByRole('button', { name: 'Buluşma planı' }).click()
  await page.getByLabel('Plan şehri', { exact: true }).fill('İzmir')
  await page.getByLabel('Kaç kişisiniz?', { exact: true }).fill('4')
  await page.getByRole('button', { name: 'Plan öner', exact: true }).click()
  await page.getByRole('button', { name: 'Ortayol’da mekân bul', exact: true }).first().click()
  await page.getByRole('button', { name: 'Bilgileri aktar', exact: true }).click()
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('İzmir')
  await openStep(page, 'Kişiler')
  await expect(page.getByLabel('Ece ağırlığı')).toBeVisible()
  await expect(access).toBeChecked()
  await access.uncheck()
  const news = page.waitForResponse('**/api/groups/mine')
  await lookAgain(page); await news
  await expect(access).not.toBeChecked()
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ city: 'İzmir', accessible: false })
  expect(sent[0].participant_locations.map(p => p.label)).toEqual(['Ali', 'Ece'])
})

test('oda: konumlar alınamazsa söylenir ve yeniden denenir; süresi dolan oda sessizce kaybolmaz', async ({ page }) => {
  await acceptConsent(page)
  let room = { room: true, name: 'Aile', saved: false, join: 'j'.repeat(43), capacity: 8, revision: 2, step_free: false, decision: null, choices: [], expires_in: 7000,
    seats: [{ id: 'a', name: 'Ali', ready: true, travel_mode: null, managed: false }, { id: 'b', name: 'Ali', ready: true, travel_mode: 'walking', managed: false }] }
  let reads = 0
  await page.route('**/api/groups/mine', route => route.fulfill({ json: room }))
  await page.route('**/api/groups/locations', route => ++reads === 1 ? route.abort() : route.fulfill({ json: [
    { id: 'a', lat: 39.92, lng: 32.85, label: 'Ali', travel_mode: null }, { id: 'b', lat: 39.93, lng: 32.86, label: 'Ali', travel_mode: 'walking' }] }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  await expect(page.getByText(/Kişilerin konumları alınamadı: Bağlantı kurulamadı/)).toBeVisible()
  await page.getByRole('button', { name: 'Şimdi yeniden dene' }).click()
  await expect(page.getByText(/Kişilerin konumları alınamadı/)).toHaveCount(0)
  await expect(page.getByLabel('Ali ağırlığı')).toHaveCount(2)
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await page.evaluate(() => document.querySelector('.room-panel').scrollWidth - document.querySelector('.room-panel').clientWidth)).toBeLessThanOrEqual(0)
  await expect(page.getByText(/son kullanımdan iki saat sonrasına kadar çalışır/)).toBeVisible()
  room = null
  await lookAgain(page)
  await expect(page.getByText(/Odanın süresi doldu/)).toBeVisible()
  await expect(page.getByLabel('Oda adı', { exact: true })).toBeVisible()
})

// The guest page against prepared answers: what a member reads, and when the page asks again.
const token = 't'.repeat(43), joinKey = 'k'.repeat(43)
const choice = (id, more = {}) => ({ id, name: `Kafe ${id}`, provider: 'google', attributions: [], votes: 0, address: `Atatürk Cad. ${id}, Çankaya`, meeting_time: 'Cumartesi 9 Ocak, 16:00', meeting_at: '2027-01-09T16:00', opening_hours: '10:00–22:00', accessible_verified: false,
  directions_url: `https://www.google.com/maps/dir/?api=1&destination=${id}`, my_trip: { minutes: 24.3, leave_at: '15:20' }, ...more })
const member = (more = {}) => ({ seat: 1, ready: true, choices: [], vote: null, decision: null, step_free: false, place_expires_in: 3600, room: true, room_name: 'Cuma ekibi', name: 'Ayşe', travel_mode: 'transit', ...more })
async function guestPage(page, answer) {
  await acceptConsent(page)
  await page.addInitScript(([key, value]) => localStorage.setItem('ortayol-seats', JSON.stringify({ [key]: value })), [joinKey, token])
  const calls = []
  await page.route('**/api/groups/guest', route => { const body = route.request().postDataJSON(); calls.push(body); const reply = answer(body); return route.fulfill(reply.status ? reply : { json: reply }) })
  return calls
}

test('davetli: seçeneklerde saat, adres ve yalnızca kendi yolu görünür; karar öne çıkar', async ({ page }) => {
  let view = member({ choices: [choice('1'), choice('2', { my_trip: null, directions_url: 'javascript:alert(1)' })] })
  const calls = await guestPage(page, body => { if (body.action === 'vote') view = { ...view, vote: body.candidate_id }; return view })
  await page.goto(`/#oda=${joinKey}`)
  const one = page.getByRole('article', { name: 'Kafe 1' }), two = page.getByRole('article', { name: 'Kafe 2' })
  await expect(one.getByText('Cumartesi 9 Ocak, 16:00')).toBeVisible()
  await expect(one.getByText('Atatürk Cad. 1, Çankaya')).toBeVisible()
  await expect(one.getByText("Yolunuz yaklaşık 24 dk, en geç 15:20'de çıkın.")).toBeVisible()
  const link = one.getByRole('link', { name: 'Kafe 1 için yol tarifi' })
  await expect(link).toHaveAttribute('rel', /noopener/)
  await expect(link).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps/)
  await expect(two.getByRole('link')).toHaveCount(0)
  await expect(two.getByText(/Yolunuz/)).toHaveCount(0)
  await two.getByRole('button', { name: 'Kafe 2 için oy ver' }).click()
  await expect(two.getByRole('button', { pressed: true })).toHaveCount(1)
  expect(calls.at(-1)).toMatchObject({ action: 'vote', candidate_id: '2' })
  // Taking the point back during a vote would reset it for everyone, so it is asked first.
  await page.getByText('Katılımım', { exact: true }).click()
  let question = ''
  page.once('dialog', dialog => { question = dialog.message(); void dialog.dismiss() })
  const before = calls.length
  await page.getByRole('button', { name: 'Konumumu geri çek' }).click()
  expect(question).toMatch(/oylama herkes için sıfırlanır/)
  expect(calls.length).toBe(before)

  view = { ...view, decision: '1' }
  await lookAgain(page)
  const decision = page.getByRole('region', { name: 'Grubun kararı' })
  await expect(decision.getByRole('heading', { name: 'Kafe 1' })).toBeVisible()
  await expect(decision.getByText('Cumartesi 9 Ocak, 16:00')).toBeVisible()
  await expect(decision.getByText("Yolunuz yaklaşık 24 dk, en geç 15:20'de çıkın.")).toBeVisible()
  await expect(page.getByRole('button', { name: /için oy ver/ })).toHaveCount(0)
  const download = page.waitForEvent('download')
  await decision.getByRole('button', { name: 'Takvime ekle: Kafe 1' }).click()
  const file = readFileSync(await (await download).path(), 'utf8')
  expect(file).toContain('DTSTART:20270109T130000Z')
  expect(file).not.toMatch(/Ayşe|24 dk|15:20/)
  // An announced decision stays for the others, so nothing has to be asked.
  await page.getByRole('button', { name: 'Konumumu geri çek' }).click()
  await expect.poll(() => calls.at(-1).action).toBe('withdraw')
  await expect(decision.getByRole('heading', { name: 'Kafe 1' })).toBeVisible()
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await sideways(page)).toBeLessThanOrEqual(0)
})

test('davetli: çalışma saati görünür; basamaksız erişim isteyene doğrulanmamış giriş söylenir', async ({ page }) => {
  let view = member({ step_free: true, choices: [choice('1'), choice('2', { accessible_verified: true, opening_hours: '24 saat açık' }), choice('3', { accessible_verified: undefined, opening_hours: null })] })
  await guestPage(page, () => view)
  await page.goto(`/#oda=${joinKey}`)
  const at = id => page.getByRole('article', { name: `Kafe ${id}` }), warning = 'Basamaksız girişi doğrulanmamış; mekânı arayıp sorun.'
  await expect(at(1).getByText('O gün 10:00–22:00 arası açık.')).toBeVisible()
  await expect(at(1).getByText(warning)).toBeVisible()
  await expect(at(2).getByText('24 saat açık.')).toBeVisible()
  await expect(at(2).getByText(warning)).toHaveCount(0)
  await expect(at(3).getByText(warning)).toHaveCount(0)
  view = { ...view, step_free: false }
  await lookAgain(page)
  await expect(page.getByText(warning)).toHaveCount(0)
})

test('davetli: sayfa 20 saniyede bir kendini yeniler, yazılanı silmez, oda bitince durur', async ({ page }) => {
  await page.clock.install()
  let reply = member({ ready: false, travel_mode: null, place_expires_in: null })
  const calls = await guestPage(page, () => reply)
  await page.goto(`/#oda=${joinKey}`)
  const field = page.getByLabel('Başlangıç noktanız', { exact: true })
  await field.fill('Mogan Gölü')
  await page.getByLabel('Nasıl geleceksiniz?').selectOption('transit')
  await page.getByRole('checkbox', { name: /Basamaksız erişime ihtiyacım var/ }).check()
  await expect(page.getByText(/adınız yazılmaz, ama kim olduğunu tahmin edebilir/)).toBeVisible()
  await field.focus()
  let before = calls.length
  await page.clock.runFor(20_000)
  await expect.poll(() => calls.length).toBe(before + 1)
  // A vote opens and is taken back while somebody types: the draft is still there.
  reply = { ...reply, choices: [choice('1'), choice('2')].map(c => ({ ...c, my_trip: null })) }
  await page.clock.runFor(20_000)
  await expect(page.getByText(/bu oylamada oy kullanamazsınız/)).toBeVisible()
  await expect(page.getByRole('button', { name: /için oy ver/ })).toHaveCount(0)
  reply = { ...reply, choices: [] }
  await page.clock.runFor(20_000)
  await expect(field).toHaveValue('Mogan Gölü')
  await expect(page.getByLabel('Nasıl geleceksiniz?')).toHaveValue('transit')
  await expect(page.getByRole('checkbox', { name: /Basamaksız erişime ihtiyacım var/ })).toBeChecked()

  reply = { status: 502, contentType: 'text/html', body: '<html><h1>502 Bad Gateway</h1></html>' }
  await page.clock.runFor(20_000)
  await expect(page.getByText('Güncel durum alınamadı; kendiliğinden yeniden denenecek.')).toBeVisible()
  await expect(field).toHaveValue('Mogan Gölü')
  await expect(page.locator('body')).not.toContainText('Bad Gateway')

  reply = { status: 404, json: { detail: 'Davet bağlantısı geçersiz veya süresi dolmuş.' } }
  await page.clock.runFor(20_000)
  await expect(page.getByRole('button', { name: 'Odaya katıl' })).toBeVisible()
  before = calls.length
  await page.clock.runFor(60_000)
  await lookAgain(page)
  expect(calls.length).toBe(before)
  // Joining what is over is answered once; the older message about the same room makes room for it.
  await expect(page.getByText('Davet bağlantısı geçersiz veya süresi dolmuş.')).toHaveCount(1)
  await page.route('**/api/groups/join', route => route.fulfill({ status: 404, json: { detail: 'Bu oda kapanmış veya süresi dolmuş.' } }))
  await page.getByLabel('Adınız', { exact: true }).fill('Ayşe')
  await page.getByRole('button', { name: 'Odaya katıl' }).click()
  await expect(page.getByText('Bu oda kapanmış veya süresi dolmuş.')).toHaveCount(1)
  await expect(page.locator('.guest-page .error')).toHaveCount(1)
  // A new seat has nothing to do with what the old one lost.
  reply = member({ ready: false, travel_mode: null, place_expires_in: null })
  await page.unroute('**/api/groups/join')
  await page.route('**/api/groups/join', route => route.fulfill({ json: { ...reply, token: 't'.repeat(43) } }))
  await page.getByRole('button', { name: 'Odaya katıl' }).click()
  await expect(page.getByLabel('Başlangıç noktanız', { exact: true })).toBeVisible()
  await page.clock.runFor(20_000)
  await expect(page.locator('.guest-page')).not.toContainText('Başlangıç noktanız silindi')
  await expect(page.locator('.guest-page .error')).toHaveCount(0)
})

test('davetli: kayıt başarısı hata gibi görünmez; başarısız kayıtta girilenler kalır; sunucunun göndermediği alanlar gizlidir', async ({ page }) => {
  let reply = member({ ready: false, travel_mode: null, place_expires_in: null }), fail = true
  const calls = await guestPage(page, body => {
    if (body.action !== 'locate') return reply
    if (fail) return { status: 422, json: { detail: [{ loc: ['body', 'location', 'lat'], msg: 'Geçersiz değer.' }] } }
    return reply = member({ step_free: Boolean(body.step_free) })
  })
  await page.goto(`/#oda=${joinKey}`)
  await choosePoint(page, '39.92,32.85')
  await page.getByRole('checkbox', { name: /Basamaksız erişime ihtiyacım var/ }).check()
  await page.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
  const problem = page.getByText('Şu bilgi eksik veya izin verilen sınırların dışında: başlangıç noktası. Düzeltip yeniden deneyin.')
  await expect(problem).toBeVisible()
  await expect(problem).toHaveClass('error')
  await expect(page.getByText(/^Seçilen: /)).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
  expect(calls.at(-1)).toMatchObject({ action: 'locate', location: { lat: 39.92, lng: 32.85 }, step_free: true })
  const saved = page.getByText(/Başlangıç noktanız kaydedildi/)
  await expect(saved).toBeVisible()
  const [r, g] = (await saved.evaluate(el => getComputedStyle(el).color)).match(/\d+/g).map(Number)
  expect(g).toBeGreaterThan(r)

  const { step_free, decision, place_expires_in, ...old } = member({ ready: false, travel_mode: null })
  reply = old
  await page.getByRole('button', { name: 'Durumu yenile' }).click()
  await expect(page.getByLabel('Başlangıç noktanız', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'Başlangıç noktamı kaydet' }).click()
  expect(calls.at(-1)).not.toHaveProperty('step_free')
})

test('oda: biri az önce ayrılmış olsa da yalnızca seçilen kişi çıkarılır', async ({ page, browser }) => {
  await acceptConsent(page)
  const link = await createRoom(page, 'Aile')
  const guest = await joinRoom(browser, link, 'Ayşe', '39.92,32.85')
  try {
    await unfold(page, 'Bağlantıyı açmayacak birini ekleyin')
    for (const name of ['Burak', 'Ceren']) {
      await page.getByLabel('Adı', { exact: true }).fill(name)
      await page.getByRole('button', { name: 'Kişi ekle' }).click()
      await expect(page.locator('.room-member', { hasText: name })).toBeVisible()
    }
    // The host still sees the old list while Ayşe leaves.
    await page.route('**/api/groups/mine', route => route.abort())
    guest.on('dialog', dialog => dialog.accept())
    await guest.getByRole('button', { name: /ayrıl/i }).click()
    await expect(guest.getByLabel('Adınız', { exact: true })).toBeVisible()
    await expect(page.locator('.room-member', { hasText: 'Ayşe' })).toBeVisible()
    await page.getByRole('button', { name: 'Burak kişisini odadan çıkar' }).click()
    await expect(page.locator('.room-member')).toHaveCount(1)
    await expect(page.locator('.room-member')).toContainText('Ceren')
  } finally { await guest.close() }
})

test('oda: kimse katılmadan yazılan istek anlaşılır ve uygulanır', async ({ page }) => {
  await acceptConsent(page)
  await createRoom(page, 'Aile')
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Cumartesi akşam bir kahve içelim, herkes eşit yol gitsin, çevreci olsun')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await expect(page.getByRole('list', { name: 'Uygulanırsa değişecekler' })).toContainText(/Saat aralığı: Cumartesi .*18:00/)
  // Nobody has added a place yet, so there is nothing to search with; the bar says so.
  await expect(page.getByRole('button', { name: 'Uygula ve mekânları bul' })).toBeDisabled()
  await expect(page.getByText('Odada en az iki kişinin konum eklemesi bekleniyor.')).toBeVisible()
  await page.getByRole('button', { name: 'Değerleri uygula' }).click()
  await openStep(page, 'Yer ve saat')
  await expect(page.getByLabel('En geç')).toHaveValue('22:00')
})

test('oda: kayıtlı odanın bağlantısı sayfa yenilenince de durur', async ({ page }) => {
  await acceptConsent(page)
  const link = await createRoom(page, 'Aile')
  await settings(page)
  await page.getByLabel('Sık buluşuyorsanız odayı kaydedin').fill('Aile')
  await page.getByRole('button', { name: 'Odayı kaydet' }).click()
  await page.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
  await page.getByRole('button', { name: 'Aç', exact: true }).click()
  await expect(page.getByLabel('Oda bağlantısı', { exact: true })).toHaveValue(link)
  await page.reload()
  await openStep(page, 'Kişiler')
  await expect(page.getByLabel('Oda bağlantısı', { exact: true })).toHaveValue(link)
  await expect(page.getByText('Bu odanın bağlantısı bu cihazda yok.')).toHaveCount(0)
})

test('oda: basamaksız erişim ihtiyacı kalkınca oda sahibinin ayarı da kapanır, sonuçların altında değil', async ({ page }) => {
  await acceptConsent(page)
  let needed = true
  await serveRoom(page, () => preparedRoom({ step_free: needed, revision: needed ? 2 : 3 }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })
  await expect(toggle).toBeChecked()
  await nameCity(page)
  await find(page)
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  needed = false
  await lookAgain(page)
  await expect(page.getByText(/Grupta basamaksız erişim ihtiyacı/)).toHaveCount(0)
  await openStep(page, 'Kişiler')
  await expect(toggle).toBeChecked()
  await openStep(page, 'Öneriler')
  await page.getByRole('button', { name: 'Aramayı sil' }).click()
  await openStep(page, 'Kişiler')
  await expect(toggle).not.toBeChecked()
})

test('oda: ihtiyacı olan kişi ayrılınca yeniden arama basamaksız koşulu olmadan yapılır', async ({ page }) => {
  await acceptConsent(page)
  let needed = true
  const sent = []
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/scenarios')) sent.push(request.postDataJSON().accessible) })
  const people = [{ id: 'a', lat: 39.92, lng: 32.85, label: 'Ali', travel_mode: null }, { id: 'b', lat: 39.93, lng: 32.86, label: 'Ece', travel_mode: null }, { id: 'c', lat: 39.94, lng: 32.87, label: 'Can', travel_mode: null }]
  const here = () => needed ? people : people.slice(0, 2)
  await serveRoom(page, () => preparedRoom({ step_free: needed, revision: needed ? 2 : 3, seats: here().map(p => ({ id: p.id, name: p.label, ready: true, travel_mode: null, managed: false })) }))
  await page.route('**/api/groups/locations', route => route.fulfill({ json: here() }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })
  await expect(toggle).toBeChecked()
  await nameCity(page)
  await find(page)
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  needed = false
  await lookAgain(page)
  await page.getByRole('button', { name: 'Konumları güncelle' }).click()
  await openStep(page, 'Kişiler')
  await expect(toggle).not.toBeChecked()
  await find(page)
  await expect.poll(() => sent).toEqual([true, false])
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  await openStep(page, 'Kişiler')
  await expect(toggle).not.toBeChecked()
})

test('oda: istekte de yazılan basamaksız erişim odadaki ihtiyaç kalkınca açık kalır', async ({ page }) => {
  await acceptConsent(page)
  let needed = true
  await serveRoom(page, () => preparedRoom({ step_free: needed, revision: needed ? 2 : 3 }))
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: /Basamaksız erişim gerekli/ })
  await expect(toggle).toBeChecked()
  await openWish(page)
  await page.getByLabel('İsteğiniz').fill('Annem tekerlekli sandalye kullanıyor, çevreci olsun')
  await page.getByRole('button', { name: 'Öneri oluştur' }).click()
  await page.getByRole('button', { name: 'Değerleri uygula' }).click()
  await openStep(page, 'Kişiler')
  needed = false
  await lookAgain(page)
  await expect(page.getByText(/Grupta basamaksız erişim ihtiyacı/)).toHaveCount(0)
  await expect(toggle).toBeChecked()
})

test('oda: aynı adlı iki kayıtlı odadan yalnızca açık olanın bağlantısı görünür', async ({ page, context }) => {
  await acceptConsent(page)
  await openPeople(page)
  await page.getByRole('button', { name: 'Oda kur', exact: true }).first().click()
  const link = target => target.getByLabel('Oda bağlantısı', { exact: true })
  const save = async () => {
    await page.getByRole('button', { name: 'Odayı kur', exact: true }).click()
    await settings(page)
    await page.getByRole('button', { name: 'Odayı kaydet' }).click()
    await expect(page.getByText('Kayıtlı', { exact: true })).toBeVisible()
    const value = await link(page).inputValue()
    await page.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
    return value
  }
  const first = await save(), second = await save()
  await page.getByRole('button', { name: 'Aç', exact: true }).last().click()
  await expect(link(page)).toHaveValue(first)
  const other = await context.newPage()
  await openPeople(other)
  await expect(link(other)).toHaveValue(first)
  await settings(other)
  await other.getByRole('button', { name: 'Bu buluşmayı bitir' }).click()
  await other.getByRole('button', { name: 'Aç', exact: true }).first().click()
  await expect(link(other)).toHaveValue(second)
  await lookAgain(page)
  await expect(link(page)).toHaveValue(second)
})
