import { test, expect, acceptConsent, find, openMore, openPlace, openStep } from './helpers.js'

test('ilk açılışta nasıl kullanılır rehberi gösterilir, atlanır ve başlıktan yeniden açılır', async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem('ortayol-guide-test', '1'))
  await acceptConsent(page)
  await page.goto('/')
  const guide = page.getByRole('dialog', { name: 'Nerede, ne yapacaksınız?' })
  await expect(guide).toBeVisible()
  await expect(page.getByText('Nasıl kullanılır? · 1/4')).toBeVisible()
  await page.getByRole('button', { name: 'İleri' }).click()
  await expect(page.getByRole('dialog', { name: 'Kimler geliyor?' })).toContainText('oda kurup bağlantıyı paylaşın')
  await page.getByRole('button', { name: 'Geri' }).click()
  await expect(guide).toBeVisible()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'İleri' }).click()
  await expect(page.getByRole('dialog', { name: 'Herkese uygun yeri görün' })).toContainText('oylama ve karar')
  await page.getByRole('button', { name: 'Başlayalım' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Seen once: not shown again after a reload.
  await page.reload()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Reopened from the header; Escape closes it.
  await page.getByRole('button', { name: 'Nasıl kullanılır?' }).first().click()
  await expect(page.getByRole('dialog', { name: 'Nerede, ne yapacaksınız?' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('rehber Atla ile kapanır ve sonuç alanı boşken ne yapılacağını söyler', async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem('ortayol-guide-test', '1'))
  await acceptConsent(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Atla' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openStep(page, 'Öneriler')
  await expect(page.getByText('Öneriler burada görünecek')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Buluşma yerini bul', exact: true })).toBeEnabled()
})

test('tarayıcının geri düğmesi rehberi kapatır; rehber sonra baştan başlar', async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem('ortayol-guide-test', '1'))
  await acceptConsent(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'İleri' }).click()
  await expect(page.getByText('Nasıl kullanılır? · 2/4')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Nerede, ne yapacaksınız?' })).toBeVisible()
  await page.getByRole('button', { name: 'Nasıl kullanılır?' }).click()
  await expect(page.getByText('Nasıl kullanılır? · 1/4')).toBeVisible()
  // It was seen, however it was closed. An open sheet does not come back with a reload.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Nerede, ne yapacaksınız?' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

// The way through the page: four steps, sheets over them and one bar at the bottom.
const names = ['Yer ve saat', 'Kişiler', 'Öncelikler', 'Öneriler']
const headings = ['Nerede, ne yapacaksınız?', 'Kimler geliyor?', 'Neye önem veriyorsunuz?', 'Önerilen yerler']
const heading = (page, step) => page.getByRole('heading', { name: headings[names.indexOf(step)], exact: true })
const stepButton = (page, step) => page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: new RegExp(`^${step}`) })
const bar = page => page.getByRole('group', { name: 'Sonraki adım' })
const onPhone = page => page.viewportSize().width < 1100
const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('yalnızca seçilen adım görünür; adımlar durumunu söyler ve yazılanlar kaybolmaz', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  // Nothing takes the focus while the page opens.
  await expect(page.locator('body')).toBeFocused()
  await page.getByLabel('Şehir', { exact: true }).fill('')
  await expect(stepButton(page, 'Yer ve saat')).toHaveAccessibleName(/^Yer ve saat, eksik/)
  await page.getByLabel('Şehir', { exact: true }).fill('İzmir')
  await expect(stepButton(page, 'Yer ve saat')).toHaveAccessibleName(/^Yer ve saat, hazır/)
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).first().fill('39.92,32.85')
  await expect(stepButton(page, 'Kişiler')).toHaveAccessibleName(/^Kişiler, 1 kişinin yeri belli/)
  await expect(stepButton(page, 'Öneriler')).toHaveAccessibleName(/^Öneriler, henüz arama yapılmadı/)
  for (const step of [...names].reverse()) {
    await openStep(page, step)
    await expect(heading(page, step)).toBeFocused()
    await expect(page.locator('.finder .step:visible')).toHaveCount(1)
    await expect(page.locator('.step-bar:visible [aria-current=step]')).toHaveText(new RegExp(step))
    expect(await page.evaluate(() => scrollY)).toBe(0)
  }
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('İzmir')
  await openStep(page, 'Kişiler')
  await expect(page.getByLabel('Yer adı, link veya koordinat', { exact: true }).first()).toHaveValue('39.92,32.85')
})

test('alttaki çubuk hep ekrandadır, içeriği örtmez ve iki adımda sonuca götürür', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  const clear = async () => {
    await expect(bar(page)).toBeInViewport({ ratio: 1 })
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
    const [content, action] = [await page.locator('.app-footer').boundingBox(), await bar(page).boundingBox()]
    expect(content.y + content.height).toBeLessThanOrEqual(action.y + 1)
  }
  await clear()
  await bar(page).getByRole('button', { name: 'Devam' }).click()
  await expect(heading(page, 'Kişiler')).toBeFocused()
  await clear()
  await bar(page).getByRole('button', { name: 'Öncelikler' }).click()
  await expect(heading(page, 'Öncelikler')).toBeFocused()
  await clear()
  await bar(page).getByRole('button', { name: 'Buluşma yerini bul' }).click()
  await expect(heading(page, 'Öneriler')).toBeFocused()
  await expect(stepButton(page, 'Öneriler')).toHaveAccessibleName(/^Öneriler, 3 öneri/)
  await expect(page.locator('.recommendation-card').first()).toBeInViewport()
  await expect(page.getByText(/Yerel test verisi: /)).toBeInViewport()
  // There is nothing left to do here, so no empty bar covers the places.
  await expect(bar(page)).toHaveCount(0)
  // As long as nothing changed, the other steps lead back to the results instead of searching again.
  for (const step of ['Kişiler', 'Öncelikler']) {
    await openStep(page, step)
    await expect(bar(page).getByRole('button', { name: 'Buluşma yerini bul' })).toHaveCount(0)
    await bar(page).getByRole('button', { name: 'Önerileri gör' }).click()
    await expect(heading(page, 'Öneriler')).toBeFocused()
  }
  await openMore(page)
  await page.getByLabel('En fazla süre (dk)', { exact: true }).fill('90')
  await expect(stepButton(page, 'Öneriler')).toHaveAccessibleName(/^Öneriler, güncel değil/)
  await openStep(page, 'Öneriler')
  await bar(page).getByRole('button', { name: 'Sonuçları güncelle' }).click()
  await expect(stepButton(page, 'Öneriler')).toHaveAccessibleName(/^Öneriler, \d öneri/)
  await expect(bar(page)).toHaveCount(0)
})

test('tarayıcının geri düğmesi önce açık pencereyi kapatır, sonra önceki adıma döner', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await find(page)
  await expect(heading(page, 'Öneriler')).toBeFocused()
  await openPlace(page, 1)
  if (onPhone(page)) {
    await page.goBack()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('.recommendation-card .card-main').nth(1)).toBeFocused()
    // Closed by its own button, the sheet leaves nothing behind to go back to.
    const place = await openPlace(page)
    await place.getByRole('button', { name: 'Kapat' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await expect(page.locator('.recommendation-card').first()).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Kişiler')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Yer ve saat')).toBeVisible()
  await page.goForward()
  await expect(heading(page, 'Kişiler')).toBeVisible()
  // The planner is a place on the same way.
  await page.getByRole('button', { name: 'Buluşma planı', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Birlikte ne yapalım?' })).toBeFocused()
  await page.goBack()
  await expect(heading(page, 'Kişiler')).toBeVisible()
})

test('yenilenen sayfa adımında kalır ve geri düğmesi önceki adıma döner', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await openStep(page, 'Kişiler')
  await openStep(page, 'Öncelikler')
  await page.reload()
  await expect(heading(page, 'Öncelikler')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Kişiler')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Yer ve saat')).toBeVisible()
})

test('odaklanan alan üstteki ve alttaki çubuğun arkasında kalmaz', async ({ page }) => {
  await acceptConsent(page)
  await page.route('**/api/scenarios', route => route.fulfill({ status: 429, json: { detail: 'Günlük kota doldu; yeni çağrı yapılmadı. Kota gece yarısı yenilenir, girdiğiniz bilgiler o zamana kadar bu sayfada kalır.' } }))
  await page.setViewportSize({ width: page.viewportSize().width, height: 620 })
  await page.goto('/')
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const fields = page.getByLabel('Yer adı, link veya koordinat', { exact: true })
  for (const [index, place] of ['39.92,32.85', '39.93,32.86', '39.94,32.87'].entries()) await fields.nth(index).fill(place)
  await find(page)
  await expect(bar(page).getByRole('alert')).toContainText('Günlük kota doldu')
  await heading(page, 'Kişiler').focus()
  // Every stop of the Tab key between the heading and the bar can be seen.
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab')
    const at = await page.evaluate(() => {
      const here = document.activeElement, box = here.getBoundingClientRect()
      return here.closest('#people-step') && { name: here.getAttribute('aria-label') || here.textContent, top: box.top - document.querySelector('.finder .step-bar').getBoundingClientRect().bottom, bottom: document.querySelector('.action-bar').getBoundingClientRect().top - box.bottom }
    })
    if (!at) break
    expect(at.top, at.name).toBeGreaterThanOrEqual(0)
    expect(at.bottom, at.name).toBeGreaterThanOrEqual(0)
  }
  await expect(page.locator('#people-step :focus')).toHaveCount(0)
})

test('başka mekânın ayrıntıları en baştan açılır; geniş ekranda hangisi olduğu söylenir', async ({ page }) => {
  await acceptConsent(page)
  await page.setViewportSize({ width: page.viewportSize().width, height: 620 })
  await page.goto('/')
  await find(page)
  const body = place => place.locator('.sheet-body'), top = place => body(place).evaluate(el => el.scrollTop)
  const first = await openPlace(page)
  await body(first).evaluate(el => { el.scrollTop = 200 })
  expect(await top(first)).toBeGreaterThan(0)
  if (onPhone(page)) await first.getByRole('button', { name: 'Kapat' }).click()
  const second = await openPlace(page, 1)
  expect(await top(second)).toBe(0)
  if (onPhone(page)) return
  const name = await second.getByRole('heading', { level: 2 }).textContent()
  await expect(page.locator('main > [role=status]')).toHaveText(`${name} ayrıntıları gösteriliyor.`)
  // The panel is the next stop after the cards and scrolls with the keys.
  await page.locator('.recommendation-card').last().getByRole('link', { name: / için yol tarifi$/ }).focus()
  await page.keyboard.press('Tab')
  await expect(body(second)).toBeFocused()
})

test('mekân türleri penceresi süzer, odağı içeride tutar ve kapanınca geri verir', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  const opener = page.getByRole('button', { name: 'Tüm türler' }), sheet = page.getByRole('dialog', { name: 'Mekân türleri' })
  await opener.focus()
  await page.keyboard.press('Enter')
  await expect(sheet.getByRole('heading', { name: 'Mekân türleri' })).toBeFocused()
  const words = sheet.getByLabel('Tür ara')
  // Without the Turkish letters too.
  await words.fill('kahvalti')
  await expect(sheet.getByRole('checkbox')).toHaveCount(1)
  await sheet.getByRole('checkbox', { name: /Kahvaltı/ }).check()
  await expect(sheet.getByRole('status')).toHaveText('2/5 seçili')
  await words.fill('zzz')
  await expect(sheet.getByText('Bu adla bir tür yok.')).toBeVisible()
  // Escape empties the search field first, then it closes the sheet.
  await page.keyboard.press('Escape')
  await expect(words).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(opener).toBeFocused()
  await expect(page.getByRole('group', { name: 'Mekân türü' }).getByRole('button', { name: /Kahvaltı/, pressed: true })).toBeVisible()
  await opener.click()
  await expect(words).toHaveValue('')
  await sheet.getByRole('button', { name: 'Tamam' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Bu adla bir tür yok.')
  // Selecting text with the mouse may end beside the sheet; only a press beside it closes it.
  await opener.click()
  await words.fill('kahvaltı')
  const field = await words.boundingBox()
  await page.mouse.move(field.x + 40, field.y + field.height / 2)
  await page.mouse.down()
  await page.mouse.move(4, 4)
  await page.mouse.up()
  await expect(sheet).toBeVisible()
  await page.mouse.click(4, 4)
  await expect(sheet).toHaveCount(0)
})

test('şehir boşken arama başlamaz; ilk adım açılır ve alan hazır bekler', async ({ page }) => {
  await acceptConsent(page)
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  await page.goto('/')
  await page.getByLabel('Şehir', { exact: true }).fill(' ')
  await find(page)
  const city = page.getByLabel('Şehir', { exact: true })
  await expect(city).toBeFocused()
  await expect(city).toHaveAccessibleDescription('Şehir yazın.')
  await city.fill('Ankara')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(posts).toBe(0)
})

test('“Devam”a iki kez basmak kendiliğinden arama başlatmaz', async ({ page }) => {
  await acceptConsent(page)
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  await page.goto('/')
  // The button of the next step stands in the same place, so the second tap lands on it.
  await page.getByRole('button', { name: 'Devam', exact: true }).dblclick()
  await expect(heading(page, 'Kişiler')).toBeVisible()
  await page.waitForTimeout(600)
  expect(posts).toBe(0)
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
})

test('rehberin son düğmesine iki kez basmak arkadaki düğmeyi çalıştırmaz', async ({ page }) => {
  await acceptConsent(page)
  let posts = 0
  page.on('request', r => { if (r.method() === 'POST') posts++ })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  // On a phone the last button of the guide stands right over the button that searches.
  await openStep(page, 'Öncelikler')
  await page.getByRole('button', { name: 'Nasıl kullanılır?' }).click()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'İleri', exact: true }).click()
  await page.getByRole('button', { name: 'Başlayalım' }).dblclick()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.waitForTimeout(600)
  expect(posts).toBe(0)
})

test('yanlış alanın açıklaması da alttaki çubuğun üstünde görünür', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  const places = page.getByLabel('Yer adı, link veya koordinat', { exact: true }), good = ['39.92,32.85', '39.93,32.86', '39.94,32.87']
  const seen = async (field, remark, what) => {
    await expect(field, what).toBeFocused()
    const [box, text, action] = [await field.boundingBox(), await remark.boundingBox(), await bar(page).boundingBox()]
    const top = await page.locator('.finder .step-bar').evaluate(el => el.getBoundingClientRect().bottom)
    expect(box.y, what).toBeGreaterThanOrEqual(top)
    expect(text.y + text.height, what).toBeLessThanOrEqual(action.y)
  }
  const wide = page.viewportSize().width
  for (const [width, height] of onPhone(page) ? [[390, 844], [390, 664], [360, 640], [320, 568]] : [[wide, 1000], [wide, 620]]) {
    await page.setViewportSize({ width, height })
    for (const wrong of ['', 'invalid-location']) for (let person = 0; person < 3; person++) {
      await openStep(page, 'Kişiler')
      for (let i = 0; i < 3; i++) await places.nth(i).fill(i === person ? wrong : good[i])
      await openStep(page, 'Öncelikler')
      await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
      await seen(places.nth(person), page.locator(`#place-${person}-problem`), `${width}x${height}, person ${person + 1}, "${wrong}"`)
    }
  }
})

// Long names without a space must not push the minutes away or run over them.
test('boşluksuz uzun adlar dakikaların üstüne binmez', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  for (const [index, place] of ['39.92,32.85', '39.93,32.86', '39.94,32.87'].entries()) {
    await page.getByLabel('Ad', { exact: true }).nth(index).fill(`Uzunisimlikatilimci${index}`.repeat(3))
    await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).nth(index).fill(place)
  }
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await page.locator('summary', { hasText: 'İki mekânı karşılaştır' }).click()
  // How far a text reaches out of its own box.
  const over = area => area.evaluate(el => Math.max(...[...el.querySelectorAll('dt, dd, .facts span, .facts strong')].map(part => part.scrollWidth - part.clientWidth)))
  for (const [width, height] of onPhone(page) ? [[390, 844], [320, 568], [720, 900]] : [[1440, 1000], [1100, 800]]) {
    await page.setViewportSize({ width, height })
    expect(await over(page.locator('.comparison')), `comparison ${width}`).toBeLessThanOrEqual(0)
    const place = await openPlace(page), box = await place.boundingBox()
    await expect(place.getByText('Uzunisimlikatilimci0'.repeat(3)).first()).toBeVisible()
    for (const minutes of await place.locator('.facts strong').all()) { const at = await minutes.boundingBox(); if (at) expect(at.x + at.width, `details ${width}`).toBeLessThanOrEqual(box.x + box.width) }
    if (onPhone(page)) await place.getByRole('button', { name: 'Kapat' }).click()
    expect(await sideways(page), `${width}`).toBeLessThanOrEqual(0)
  }
})

// Windows can replace every colour of the page; what is chosen must still differ from the rest.
test('yüksek karşıtlıkta seçilenler ayırt edilir', async ({ page }) => {
  await acceptConsent(page)
  await page.emulateMedia({ forcedColors: 'active' })
  await page.goto('/')
  const look = option => option.evaluate(el => { const { backgroundColor, color } = getComputedStyle(el); return `${backgroundColor} ${color}` })
  const system = await page.evaluate(() => {
    const sample = document.body.appendChild(document.createElement('i'))
    sample.style.cssText = 'forced-color-adjust: none; background: Highlight; color: HighlightText'
    const { backgroundColor, color } = getComputedStyle(sample)
    sample.remove()
    return `${backgroundColor} ${color}`
  })
  const differs = async group => {
    await expect.poll(() => look(group.locator('[aria-pressed=true]').first())).toBe(system)
    expect(await look(group.locator('[aria-pressed=false]').first())).not.toBe(system)
    // Every word and icon in the chosen one has the colour that belongs to its background.
    const colours = await group.locator('[aria-pressed=true]').first().evaluate(el => [el, ...el.querySelectorAll('*')].map(part => getComputedStyle(part).color))
    expect(new Set(colours).size).toBe(1)
  }
  await differs(page.getByRole('group', { name: 'Mekân türü' }))
  await differs(page.getByRole('group', { name: 'Buluşma saati' }))
  await openStep(page, 'Öncelikler')
  await differs(page.locator('.profile-control'))
  await differs(page.getByRole('group', { name: 'Herkese adil yol süresi' }))
  const engines = page.getByRole('navigation', { name: 'Ortayol bölümleri' }).getByRole('button')
  await expect.poll(() => look(engines.first())).toBe(system)
  expect(await look(engines.last())).not.toBe(system)
  // The step that is open and the one that has the focus are marked in different ways.
  const outline = step => stepButton(page, step).evaluate(el => getComputedStyle(el).outlineStyle)
  await stepButton(page, 'Kişiler').focus()
  expect(await outline('Öncelikler')).toBe('none')
  await page.keyboard.press('Tab')
  await expect(stepButton(page, 'Öncelikler')).toBeFocused()
  expect(await outline('Öncelikler')).toBe('solid')
})

test('hiçbir adım uzun sayfaya dönüşmez', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  const [phone, height] = [onPhone(page), () => page.evaluate(() => document.documentElement.scrollHeight)]
  // The agreed limits with a little room for the letters of other systems.
  const fits = async (small, large) => expect(await height()).toBeLessThanOrEqual((phone ? small : large) + 30)
  await fits(844, 1000)
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await fits(1000, 1000)
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  for (const [index, place] of ['39.92,32.85', '39.93,32.86', '39.94,32.87'].entries()) await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).nth(index).fill(place)
  await fits(1080, 1000)
  await openStep(page, 'Öncelikler')
  await fits(1000, 1000)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  await expect(heading(page, 'Öneriler')).toBeFocused()
  await fits(1350, 1300)
})

test('dar, yatık ve büyük yazılı ekranlarda adımlar ve pencereler yana taşmaz', async ({ page }) => {
  await acceptConsent(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Saat aralığı seç' }).click()
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Konumları ben gireyim' }).click()
  for (const [index, place] of ['39.92,32.85', '39.93,32.86', '39.94,32.87'].entries()) await page.getByLabel('Yer adı, link veya koordinat', { exact: true }).nth(index).fill(place)
  await find(page)
  await expect(page.locator('.recommendation-card')).toHaveCount(3)
  const walk = async size => {
    for (const step of names) { await openStep(page, step); expect(await sideways(page), `${step} ${size}`).toBeLessThanOrEqual(0) }
    const place = await openPlace(page)
    expect(await place.evaluate(el => el.scrollWidth - el.clientWidth), `details ${size}`).toBeLessThanOrEqual(0)
    if (onPhone(page)) await place.getByRole('button', { name: 'Kapat' }).click()
    await openStep(page, 'Yer ve saat')
    await page.getByRole('button', { name: /^Tüm türler/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Mekân türleri' })
    expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth), `types ${size}`).toBeLessThanOrEqual(0)
    await expect(sheet.getByRole('button', { name: 'Tamam' })).toBeInViewport({ ratio: 1 })
    await sheet.getByRole('button', { name: 'Tamam' }).click()
  }
  for (const [width, height] of [[320, 568], [844, 390]]) { await page.setViewportSize({ width, height }); await walk(`${width}x${height}`) }
  // Twice the letters on an ordinary phone.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addStyleTag({ content: ':root { font-size: 200% !important }' })
  await walk('200%')
  // The names of the sample people are not squeezed into a column of single letters.
  await page.setViewportSize({ width: 320, height: 700 })
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Örnek konumlarla dene' }).click()
  for (const name of await page.locator('.participant-row.sample strong').all()) expect((await name.boundingBox()).width).toBeGreaterThan(150)
})
