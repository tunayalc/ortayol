import { test, expect, acceptConsent } from './helpers.js'

const hexagon = (lat, lng) => Array.from({ length: 6 }, (_, i) => [lat + 0.0045 * Math.cos(i * Math.PI / 3), lng + 0.0057 * Math.sin(i * Math.PI / 3)])
const demandCell = (id, lat, lng, more) => ({ cell: id, boundary: hexagon(lat, lng), lat, lng, meetings: 10, avg_people: 3, avg_longest_trip_minutes: 30, transit_share: 0.6, trips_per_day: null, access: null, ...more })
const demand = [
  demandCell('a', 38.42, 27.14, { meetings: 120, trips_per_day: 900, access: 'good' }),
  demandCell('b', 38.46, 27.21, { meetings: 25, trips_per_day: 12, access: 'weak' }),
  demandCell('c', 38.40, 27.05, { meetings: 10, trips_per_day: 0, access: 'weak' }),
  demandCell('d', 39.92, 32.85, { meetings: 50 }),
]
// About as many cells as İzmir has.
const network = Array.from({ length: 2000 }, (_, i) => {
  const trips = (i * 7) % 300 + 1
  return { cell: `n${i}`, boundary: hexagon(38.2 + Math.floor(i / 50) * 0.008, 26.8 + (i % 50) * 0.01), trips_per_day: trips, access: trips < 36 ? 'weak' : trips >= 144 ? 'good' : 'medium' }
})
const cityName = { izmir: 'İzmir', konya: 'Konya' }

async function openPanel(page, { cells = demand, cities = true } = {}) {
  const asked = [], hosts = new Set()
  page.on('request', r => { const url = new URL(r.url()); if (url.protocol.startsWith('http')) hosts.add(url.hostname); if (url.pathname.startsWith('/api/city')) asked.push(url.pathname + url.search) })
  await page.route('https://tile.openstreetmap.org/**', route => route.fulfill({ status: 204 }))
  await page.route('**/api/city/demand*', route => route.fulfill({ json: { days: Number(new URL(route.request().url()).searchParams.get('days')), min_meetings: 10, min_days: 3, rounded_to: 5, cells } }))
  await page.route('**/api/city/access*', route => {
    const city = new URL(route.request().url()).searchParams.get('city')
    return route.fulfill({ json: { city, name: cityName[city], attribution: `${cityName[city]} Büyükşehir Belediyesi Açık Veri`, date: '2027-01-05', weak_under: 36, good_from: 144, cells: network } })
  })
  await page.route('**/api/runtime-config', route => route.fulfill({ json: { capabilities: {}, ...(cities ? { transit_cities: {
    izmir: { name: 'İzmir', available: true, attribution: 'İzmir Büyükşehir Belediyesi Açık Veri' }, konya: { name: 'Konya', available: true, attribution: 'Konya Büyükşehir Belediyesi Açık Veri' },
    kocaeli: { name: 'Kocaeli', available: false, attribution: 'Kocaeli' } } } : {}) } }))
  await page.goto('/#sehir')
  await expect(page.getByRole('heading', { name: 'Gruplara nerede buluşma öneriliyor?' })).toBeVisible()
  return { asked, hosts }
}

test('şehir paneli önerilen bölgeleri, açıklamayı ve aynı bilgiyi veren listeyi gösterir', async ({ page }) => {
  const { asked, hosts } = await openPanel(page)
  await expect(page.getByText(/en az 3 ayrı günde toplam en az 10 buluşma önerilen bölgeler gösterilir\. Sayılar 5'in katına aşağı yuvarlanır, süreler yaklaşıktır; bugünün verisi gün bitince eklenir/)).toBeVisible()
  const legend = page.getByRole('list', { name: 'Harita renkleri' })
  await expect(legend.getByRole('listitem')).toHaveText(['10–20 buluşma', '25–45 buluşma', '50–95 buluşma', '100 ve üzeri buluşma'])
  const list = page.getByRole('table', { name: 'Önerilen buluşma bölgeleri' })
  await expect(list.getByRole('row')).toHaveCount(5)
  await expect(list.getByRole('row').nth(1).getByRole('cell')).toHaveText(['38.420, 27.140', '120', '3', 'yaklaşık 30 dk', '%60', 'İyi'])
  await expect(list.getByRole('row').nth(4).getByRole('cell').last()).toHaveText('Veri yok')
  // Many suggestions, few trips: the two weak cells, the busiest first.
  const gaps = page.getByRole('table', { name: 'Yüksek talep, zayıf erişim' })
  await expect(gaps.getByRole('row').nth(1).getByRole('cell')).toHaveText(['38.460, 27.210', '25', '12'])
  await expect(gaps.getByRole('row')).toHaveCount(3)
  await expect(page.getByText(/grubun gerçekten orada buluştuğunu göstermez/)).toBeHidden()
  await page.getByText('Bu veriler nasıl hazırlanıyor?').click()
  await expect(page.getByText(/grubun gerçekten orada buluştuğunu göstermez/)).toBeVisible()
  await expect(page.getByText('Sefer verisi: İzmir Büyükşehir Belediyesi Açık Veri, Konya Büyükşehir Belediyesi Açık Veri.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'OpenStreetMap gizlilik politikası' })).toHaveAttribute('href', 'https://osmfoundation.org/wiki/Privacy_Policy')

  // Everything on the map can be reached from the list with the keyboard.
  await gaps.getByRole('button', { name: '38.460, 27.210 bölgesini haritada göster' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.leaflet-popup')).toContainText('25 önerilen buluşma')
  await expect(page.locator('.leaflet-popup')).toContainText('zayıf (günde 12 sefer)')
  await expect(page.getByRole('region', { name: 'Önerilen buluşma bölgeleri haritası' })).toBeFocused()

  await page.getByRole('button', { name: 'Son 90 gün' }).click()
  await expect(page.getByRole('button', { name: 'Son 90 gün' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => asked).toEqual(['/api/city/demand?days=30', '/api/city/demand?days=90'])
  expect([...hosts].filter(host => !['127.0.0.1', 'tile.openstreetmap.org'].includes(host))).toEqual([])
})

test('şehir paneli gerçek sunucuyla: onay istemeden açılır, veri yokken nedenini söyler', async ({ page }) => {
  await page.route('https://tile.openstreetmap.org/**', route => route.fulfill({ status: 204 }))
  await page.goto('/#sehir')
  await expect(page.getByText(/Bu dönemde gösterilecek bölge yok/)).toBeVisible()
  await expect(page.getByText(/en az 3 ayrı günde toplam en az 10 buluşma önerilen bölgeler gösterilir/)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('erişim katmanı yalnızca şehir seçilince yüklenir ve bir şehrin tamamı tek tuvalde çizilir', async ({ page }) => {
  const { asked } = await openPanel(page)
  await page.getByRole('button', { name: 'Toplu taşıma erişimi' }).click()
  await expect(page.getByText('Erişim haritası için şehir seçin.')).toBeVisible()
  await expect(page.getByLabel('Şehir', { exact: true }).getByRole('option')).toHaveText(['Şehir seçin', 'İzmir', 'Konya'])
  expect(asked.filter(url => url.includes('access'))).toEqual([])
  await page.getByLabel('Şehir', { exact: true }).selectOption('izmir')
  await expect(page.getByRole('heading', { name: 'İzmir: toplu taşıma erişimi' })).toBeVisible()
  await expect(page.getByText(/2000 bölgenin \d+ tanesinde erişim zayıf, \d+ tanesinde orta, \d+ tanesinde iyi\./)).toBeVisible()
  await expect(page.getByRole('list', { name: 'Harita renkleri' }).getByRole('listitem'))
    .toHaveText(['Zayıf: günde 36 seferden az', 'Orta: 36–143 sefer', 'İyi: 144 sefer ve üzeri', 'Önerilen buluşma bölgesi'])
  await expect(page.getByText(/5 Ocak 2027/)).toBeVisible()
  await expect(page.getByText('Sefer verisi: İzmir Büyükşehir Belediyesi Açık Veri.', { exact: true })).toBeVisible()
  await expect(page.locator('.city-map canvas')).toHaveCount(1)
  await expect(page.locator('.city-map .leaflet-overlay-pane path')).toHaveCount(0)
  // Moving over a drawn city must stay quick.
  const slowest = await page.evaluate(async () => {
    const map = document.querySelector('.city-map'), box = map.getBoundingClientRect()
    let worst = 0
    for (let i = 0; i < 30; i++) {
      const started = performance.now()
      map.querySelector('canvas').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: box.left + 20 + i * 8, clientY: box.top + 150 }))
      worst = Math.max(worst, performance.now() - started)
      await new Promise(resolve => setTimeout(resolve, 35))
    }
    return worst
  })
  expect(slowest).toBeLessThan(100)

  await page.getByText('Bölgeleri liste olarak göster').click()
  const list = page.getByRole('table', { name: /İzmir toplu taşıma erişimi/ })
  await expect(list.getByRole('row')).toHaveCount(21)
  await expect(list.getByRole('row').nth(1).getByRole('cell').nth(1)).toHaveText('1')
  await page.getByRole('button', { name: '20 bölge daha göster' }).click()
  await expect(list.getByRole('row')).toHaveCount(41)
  // Switching back and forth uses what was already read.
  await page.getByRole('button', { name: 'Önerilen buluşmalar' }).click()
  await page.getByRole('button', { name: 'Toplu taşıma erişimi' }).click()
  await expect(page.getByRole('heading', { name: 'İzmir: toplu taşıma erişimi' })).toBeVisible()
  expect(asked.filter(url => url.includes('access'))).toEqual(['/api/city/access?city=izmir'])
})

test('boş dönem yol gösterir, sefer verisi olmayan sunucuda erişim katmanı yoktur, hata anlaşılır biçimde söylenir', async ({ page }) => {
  const { asked } = await openPanel(page, { cells: [] })
  await expect(page.getByText(/Bu dönemde gösterilecek bölge yok/)).toBeVisible()
  await page.getByRole('button', { name: 'Son 1 yıla bak' }).click()
  await expect.poll(() => asked).toEqual(['/api/city/demand?days=30', '/api/city/demand?days=365'])
  await page.getByRole('button', { name: 'Toplu taşıma erişimine bak' }).click()
  await expect(page.getByLabel('Şehir', { exact: true })).toBeVisible()

  await openPanel(page, { cities: false })
  await page.reload()
  await expect(page.getByRole('table', { name: 'Önerilen buluşma bölgeleri' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Toplu taşıma erişimi' })).toHaveCount(0)

  await page.route('**/api/city/demand*', route => route.abort())
  await page.getByRole('button', { name: 'Son 90 gün' }).click()
  await expect(page.getByRole('alert')).toContainText('Bağlantı kurulamadı. İnternetinizi kontrol edip yeniden deneyin.')
  await page.unroute('**/api/city/demand*')
  await page.route('**/api/city/demand*', route => route.fulfill({ json: { days: 90, min_meetings: 10, rounded_to: 5, cells: demand } }))
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByRole('table', { name: 'Önerilen buluşma bölgeleri' })).toBeVisible()
})

// The server answers a file it no longer has with the start page, so an open tab meets this after every update.
test('güncellemeden sonra açık kalan sayfada şehir paneli kendini bir kez yeniler, olmazsa yol gösterir', async ({ page }) => {
  let gone = () => loads === 1, loads = 0  // by page load, because the browser may ask for a file twice
  page.on('request', r => { if (r.isNavigationRequest()) loads++ })
  await page.route('**/assets/CityPanel-*.js', route => gone() ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Ortayol</title>' }) : route.fallback())
  await openPanel(page)
  expect(loads).toBe(2)
  gone = () => true
  loads = 0
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Şehir paneli açılamadı' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveText('Bağlantınızı denetleyip sayfayı yenileyin.')
  await page.waitForTimeout(500)
  expect(loads).toBe(1)  // no page that loads itself for ever
  gone = () => false
  await page.getByRole('button', { name: 'Sayfayı yenile' }).click()
  await expect(page.getByRole('heading', { name: 'Gruplara nerede buluşma öneriliyor?' })).toBeVisible()
})

test('şehir panelinden dönülmüşse eksik dosya yüzünden arama sayfası yenilenmez', async ({ page }) => {
  await acceptConsent(page)
  let release, loads = 0
  const gate = new Promise(resolve => { release = resolve })
  page.on('request', r => { if (r.isNavigationRequest()) loads++ })
  await page.route('**/assets/CityPanel-*.js', async route => { await gate; await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Ortayol</title>' }) })
  await page.goto('/')
  await page.evaluate(() => { location.hash = '#sehir' })
  await expect(page.getByText('Yükleniyor…')).toBeVisible()
  await page.goBack()
  await page.getByLabel('Şehir', { exact: true }).fill('Trabzon')
  const answered = page.waitForResponse('**/assets/CityPanel-*.js')
  release()
  await answered
  await page.waitForTimeout(500)
  expect(loads).toBe(1)
  await expect(page.getByLabel('Şehir', { exact: true })).toHaveValue('Trabzon')
})

test('şehir paneli dar ekranda yana kaymaz; ana sayfadaki bağlantı yazılanları silmeden yeni sekmede açılır', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await openPanel(page)
  await page.getByRole('button', { name: 'Toplu taşıma erişimi' }).click()
  await page.getByLabel('Şehir', { exact: true }).selectOption('konya')
  await expect(page.getByRole('heading', { name: 'Konya: toplu taşıma erişimi' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)

  const app = await context.newPage()
  await acceptConsent(app)
  await app.goto('/')
  await app.getByLabel('Şehir', { exact: true }).fill('Bursa')
  const opened = context.waitForEvent('page')
  await app.getByRole('link', { name: 'Şehir paneli' }).click()
  await expect((await opened).getByRole('heading', { name: 'Gruplara nerede buluşma öneriliyor?' })).toBeVisible()
  await expect(app.getByLabel('Şehir', { exact: true })).toHaveValue('Bursa')
})
