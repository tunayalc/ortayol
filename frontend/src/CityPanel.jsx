import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Building2, Loader2 } from 'lucide-react'
import { api } from './api'
import { Fold } from './ui'

const periods = [[30, 'Son 30 gün'], [90, 'Son 90 gün'], [365, 'Son 1 yıl']]
// Both scales were checked for colour-blind readers on the light map; the legend and the lists say the same in words.
const demandSteps = [[100, '100 ve üzeri', '#40206E'], [50, '50–95', '#6A42A3'], [25, '25–45', '#9270C4'], [0, '10–20', '#B9A3DC']]
const accessLevels = { weak: ['Zayıf', '#B93A0A'], medium: ['Orta', '#DDA920'], good: ['İyi', '#1D5FA8'] }
const PAGE = 20

const demandColor = meetings => demandSteps.find(([from]) => meetings >= from)[2]
const accessName = level => accessLevels[level]?.[0] || 'Veri yok'
const centre = cell => cell.lat != null ? [cell.lat, cell.lng]
  : [0, 1].map(axis => cell.boundary.reduce((sum, point) => sum + point[axis], 0) / cell.boundary.length)
const place = cell => centre(cell).map(value => value.toFixed(3)).join(', ')
const people = cell => Math.round(cell.avg_people).toLocaleString('tr-TR')
const demandText = cell => `${cell.meetings} önerilen buluşma · ort. ${people(cell)} kişi · en uzun yol ort. yaklaşık ${cell.avg_longest_trip_minutes} dk${cell.access ? ` · toplu taşıma erişimi: ${accessName(cell.access).toLocaleLowerCase('tr')} (günde ${cell.trips_per_day} sefer)` : ''}`
const accessText = cell => `${accessName(cell.access)} erişim · günde ${cell.trips_per_day} sefer`
const dayName = date => new Date(`${date}T00:00:00Z`).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', timeZone: 'UTC' })

/** Two corners around most of a city's cells: a few distant villages must not make the city itself tiny. */
function middle(cells) {
  const ends = [0, 1].map(axis => {
    const values = cells.map(cell => centre(cell)[axis]).sort((a, b) => a - b), cut = Math.floor(values.length / 20)
    return [values[cut], values[values.length - 1 - cut]]
  })
  return cells.length ? [[ends[0][0], ends[1][0]], [ends[0][1], ends[1][1]]] : []
}

/** The same content as the map, for keyboards and screen readers. The roles survive the card layout on phones. */
function CellTable({ label, cells, columns, onShow }) {
  const [shown, setShown] = useState(PAGE)
  return <>
    <table className="city-table" role="table" aria-label={label}>
      <thead role="rowgroup"><tr role="row"><th role="columnheader">Bölgenin ortası</th>{columns.map(([title]) => <th role="columnheader" key={title}>{title}</th>)}</tr></thead>
      <tbody role="rowgroup">{cells.slice(0, shown).map(cell => <tr role="row" key={cell.cell}>
        <td role="cell" data-label="Bölgenin ortası"><button type="button" className="link-button" aria-label={`${place(cell)} bölgesini haritada göster`} onClick={() => onShow(cell)}>{place(cell)}</button></td>
        {columns.map(([title, value]) => <td role="cell" key={title} data-label={title}>{value(cell)}</td>)}</tr>)}</tbody>
    </table>
    {cells.length > shown && <button type="button" className="secondary" onClick={() => setShown(count => count + PAGE)}>{Math.min(PAGE, cells.length - shown)} bölge daha göster</button>}
  </>
}

const AccessCell = ({ level }) => <span>{accessLevels[level] && <i style={{ background: accessLevels[level][1] }} aria-hidden="true" />}{accessName(level)}</span>

/** Public, anonymous view for municipalities: where Ortayol suggests groups to meet and how well transit serves it. */
export default function CityPanel() {
  const [days, setDays] = useState(30), [data, setData] = useState(null), [error, setError] = useState('')
  const [cities, setCities] = useState([]), [layer, setLayer] = useState('demand'), [city, setCity] = useState('')
  const [networks, setNetworks] = useState({}), [accessError, setAccessError] = useState(''), [attempt, setAttempt] = useState(0)
  const mapNode = useRef(null), map = useRef(null), drawn = useRef(null)
  const access = layer === 'access' ? networks[city] : null

  useEffect(() => {
    let alive = true
    setData(null); setError('')
    api.cityDemand(days).then(result => { if (alive) setData(result) }, e => { if (alive) setError(e.message) })
    return () => { alive = false }
  }, [days, attempt])

  // Without the list (no timetable data on the server) the page simply has no second layer.
  useEffect(() => {
    let alive = true
    api.runtimeConfig().then(config => {
      if (alive) setCities(Object.entries(config.transit_cities || {}).filter(([, item]) => item.available).map(([id, item]) => ({ id, name: item.name, attribution: item.attribution })))
    }, () => {})
    return () => { alive = false }
  }, [attempt])

  // A city's network is a few hundred kilobytes: it is read only when somebody chooses that city.
  useEffect(() => {
    if (layer !== 'access' || !city || networks[city]) return
    let alive = true
    setAccessError('')
    api.cityAccess(city).then(result => { if (alive) setNetworks(known => ({ ...known, [city]: result })) }, e => { if (alive) setAccessError(e.message) })
    return () => { alive = false }
  }, [layer, city, attempt])

  useEffect(() => {
    if (!mapNode.current || map.current) return
    // One canvas instead of thousands of page elements keeps a whole city smooth.
    map.current = L.map(mapNode.current, { scrollWheelZoom: false, zoomControl: false, renderer: L.canvas({ padding: 0.3 }) }).setView([39.0, 35.0], 6)
    L.control.zoom({ zoomInTitle: 'Yakınlaştır', zoomOutTitle: 'Uzaklaştır' }).addTo(map.current)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '&copy; OpenStreetMap katkıcıları',
    }).addTo(map.current)
    drawn.current = L.featureGroup().addTo(map.current)
    return () => { map.current?.remove(); map.current = null }
  }, [])

  useEffect(() => {
    if (!map.current) return
    drawn.current.clearLayers()
    const draw = (cells, style, text) => cells.forEach(cell => L.polygon(cell.boundary, style(cell)).bindTooltip(text(cell), { sticky: true }).addTo(drawn.current))
    if (layer === 'access') {
      draw(access?.cells || [], cell => ({ color: accessLevels[cell.access][1], weight: 0.6, fillOpacity: 0.55 }), accessText)
      draw(data?.cells || [], () => ({ color: '#1A1A1A', weight: 2, fillOpacity: 0 }), demandText)
      return
    }
    const style = cell => ({ color: '#40206E', weight: 1.5, fillColor: demandColor(cell.meetings), fillOpacity: 0.7 })
    draw(data?.cells || [], style, demandText)
    // Seen from far away a cell is smaller than a pixel, so it is a dot there; the busiest lie on top.
    const dots = L.layerGroup([...(data?.cells || [])].reverse().map(cell => L.circleMarker(centre(cell), { ...style(cell), radius: 7 }).bindTooltip(demandText(cell))))
    const target = map.current, zoomed = () => { if (target.getZoom() < 10) dots.addTo(target); else dots.remove() }
    target.on('zoomend', zoomed); zoomed()
    return () => { target.off('zoomend', zoomed); dots.remove() }
  }, [data, layer, access])
  // The view moves only for new content, not when somebody switches between the layers.
  const fit = points => { if (map.current && points?.length) map.current.fitBounds(L.latLngBounds(points).pad(0.1), { maxZoom: 13, animate: false }) }
  useEffect(() => fit(data?.cells.flatMap(cell => cell.boundary)), [data])
  useEffect(() => fit(access && middle(access.cells)), [access])

  function show(cell) {
    map.current.closePopup()
    map.current.setView(centre(cell), 14)
    L.popup().setLatLng(centre(cell)).setContent(cell.meetings ? demandText(cell) : accessText(cell)).openOn(map.current)
    mapNode.current.scrollIntoView({ block: 'center' }); mapNode.current.focus({ preventScroll: true })
  }

  const cells = data?.cells || [], minimum = data?.min_meetings ?? 10, step = data?.rounded_to ?? 5
  const rule = `${data?.min_days > 1 ? `en az ${data.min_days} ayrı günde toplam ` : ''}en az ${minimum} buluşma`
  const gaps = cells.filter(cell => cell.access === 'weak')
  const weakUnder = access?.weak_under ?? 36, goodFrom = access?.good_from ?? 144
  const network = useMemo(() => [...(access?.cells || [])].sort((a, b) => a.trips_per_day - b.trips_per_day), [access])
  const count = level => network.filter(cell => cell.access === level).length
  const legend = layer === 'demand' ? [...demandSteps].reverse().map(([, text, color]) => [color, `${text} buluşma`])
    : [[accessLevels.weak[1], `Zayıf: günde ${weakUnder} seferden az`], [accessLevels.medium[1], `Orta: ${weakUnder}–${goodFrom - 1} sefer`], [accessLevels.good[1], `İyi: ${goodFrom} sefer ve üzeri`]]

  return (
    <main className="product-shell city-panel">
      <header className="app-header">
        <div className="brand-mark">
          <img className="brand-symbol" src="/favicon.svg" alt="" />
          <div><h1>Ortayol</h1><span>Şehir paneli</span></div>
        </div>
        <a className="secondary" href="/">Uygulamaya dön</a>
      </header>
      <section>
        <h2><Building2 size={24} aria-hidden="true" /> Gruplara nerede buluşma öneriliyor?</h2>
        <p>Ortayol'un önerdiği buluşma bölgelerinin anonim özeti ve bu bölgelerden geçen toplu taşıma. Belediyeler ve planlamacılar için.</p>
      </section>
      <div className="city-controls">
        <div><span id="city-period">Dönem</span><div className="segments" role="group" aria-labelledby="city-period">
          {periods.map(([value, label]) => <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>{label}</button>)}
        </div></div>
        {cities.length > 0 && <div><span id="city-layer">Haritada göster</span><div className="segments" role="group" aria-labelledby="city-layer">
          {[['demand', 'Önerilen buluşmalar'], ['access', 'Toplu taşıma erişimi']].map(([value, label]) => <button key={value} type="button" aria-pressed={layer === value} onClick={() => setLayer(value)}>{label}</button>)}
        </div></div>}
        {layer === 'access' && <label>Şehir<select aria-label="Şehir" value={city} onChange={e => { setCity(e.target.value); setAccessError('') }}>
          <option value="">Şehir seçin</option>{cities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      </div>
      {[error, layer === 'access' && accessError].filter(Boolean).map(text => <div className="city-empty" role="alert" key={text}><p>{text}</p>
        <div><button type="button" className="secondary" onClick={() => setAttempt(n => n + 1)}>Yeniden dene</button></div></div>)}
      <p role="status">{(!data && !error) || (layer === 'access' && city && !access && !accessError) ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Yükleniyor…</>
        : layer === 'access' && !city ? 'Erişim haritası için şehir seçin.' : ''}</p>
      {data && cells.length === 0 && <div className="city-empty">
        <p><strong>Bu dönemde gösterilecek bölge yok.</strong> Bir bölge, {rule} önerildikten sonra burada görünür; bugünün verisi gün bitince eklenir.</p>
        <div className="action-row">{days < 365 && <button type="button" className="secondary" onClick={() => setDays(365)}>Son 1 yıla bak</button>}
          {cities.length > 0 && layer !== 'access' && <button type="button" className="secondary" onClick={() => setLayer('access')}>Toplu taşıma erişimine bak</button>}</div>
      </div>}
      {cells.length > 0 && <div className="city-stats">
        <div><strong>{cells.reduce((sum, cell) => sum + cell.meetings, 0)}</strong><span>önerilen buluşma (en az)</span></div>
        <div><strong>{cells.length}</strong><span>önerilen buluşma bölgesi</span></div>
        <div><strong>{gaps.length}</strong><span>bölgede toplu taşıma zayıf</span></div>
      </div>}
      <div ref={mapNode} className="city-map" role="region" aria-label={layer === 'demand' ? 'Önerilen buluşma bölgeleri haritası' : 'Toplu taşıma erişimi haritası'} aria-describedby="city-map-note" />
      <ul className="city-legend" aria-label="Harita renkleri">{legend.map(([color, text]) => <li key={text}><i style={{ background: color }} aria-hidden="true" />{text}</li>)}
        {layer === 'access' && cells.length > 0 && <li><i className="outline" aria-hidden="true" />Önerilen buluşma bölgesi</li>}</ul>
      <p className="hint" id="city-map-note">{layer === 'demand' ? 'Her altıgen yaklaşık 0,7 km²; uzaktan nokta olarak görünür. Koyu renk daha çok buluşma önerisi demektir.' : `Sıradan bir hafta içi günde${access ? ` (${dayName(access.date)})` : ''} bölgeden geçen planlı sefer sayısı. Renksiz yerlerde veride durak yoktur.`} Haritadaki bilgiler aşağıda liste olarak da var.</p>
      <p className="hint">Harita görüntüleri OpenStreetMap sunucularından gelir; bu sunucular IP adresinizi görür. <a href="https://osmfoundation.org/wiki/Privacy_Policy" target="_blank" rel="noopener noreferrer">OpenStreetMap gizlilik politikası</a></p>

      {access && <section className="city-section" aria-label={`${access.name} toplu taşıma erişimi`}>
        <h3>{access.name}: toplu taşıma erişimi</h3>
        <p>{network.length} bölgenin {count('weak')} tanesinde erişim zayıf, {count('medium')} tanesinde orta, {count('good')} tanesinde iyi.</p>
        <Fold title="Bölgeleri liste olarak göster">
          <CellTable key={city} label={`${access.name} toplu taşıma erişimi, en zayıftan başlayarak`} cells={network} onShow={show}
            columns={[['Günlük sefer', cell => cell.trips_per_day], ['Erişim', cell => <AccessCell level={cell.access} />]]} /></Fold>
      </section>}
      {cells.length > 0 && cells.some(cell => cell.access) && <section className="city-section" aria-label="Yüksek talep, zayıf erişim">
        <h3>Yüksek talep, zayıf erişim</h3>
        <p>{gaps.length ? `Çok buluşma önerilen ama hafta içi günde ${weakUnder} seferden az geçen bölgeler.` : 'Açık sefer verisi olan şehirlerde, çok buluşma önerilen bölgelerin hiçbirinde erişim zayıf değil.'}</p>
        {gaps.length > 0 && <CellTable key={days} label="Yüksek talep, zayıf erişim" cells={gaps} onShow={show}
          columns={[['Önerilen buluşma', cell => cell.meetings], ['Günlük sefer', cell => cell.trips_per_day]]} />}
      </section>}
      {cells.length > 0 && <section className="city-section" aria-label="Önerilen buluşma bölgeleri">
        <h3>Önerilen buluşma bölgeleri</h3>
        <CellTable key={days} label="Önerilen buluşma bölgeleri" cells={cells} onShow={show} columns={[
          ['Önerilen buluşma', cell => cell.meetings], ['Ort. kişi', people], ['En uzun yol (ort.)', cell => `yaklaşık ${cell.avg_longest_trip_minutes} dk`],
          ['Toplu taşıma kullanan', cell => `%${Math.round(cell.transit_share * 100)}`], ['Toplu taşıma erişimi', cell => <AccessCell level={cell.access} />]]} />
      </section>}

      <div className="city-notes">
        <p className="hint">Yalnızca {rule} önerilen bölgeler gösterilir. Sayılar {step}'in katına aşağı yuvarlanır, süreler yaklaşıktır; bugünün verisi gün bitince eklenir.</p>
        <Fold title="Bu veriler nasıl hazırlanıyor?">
          <p>Bölge, gruba önerilen ilk mekânın bulunduğu altıgendir; grubun gerçekten orada buluştuğunu göstermez. Kişi konumu, ad veya oturum bilgisi saklanmaz; yalnızca grup büyüklüğü, en uzun yol süresi ve toplu taşıma kullanan kişi sayısı günlük toplam olarak tutulur.</p>
          <p>Toplu taşıma erişimi belediyelerin açık sefer verisinden hesaplanan planlı sefer sayısıdır; gecikme, doluluk ve durağa yürüme süresi içermez. Açık sefer verisi olmayan şehirlerde “Veri yok” yazar.</p></Fold>
        {cities.length > 0 && <p className="hint">Sefer verisi: {(access ? [access.attribution] : cities.map(item => item.attribution)).filter(Boolean).join(', ')}.</p>}
      </div>
    </main>
  )
}
