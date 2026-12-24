import { useEffect, useRef, useState } from 'react'
import { LocateFixed, Loader2, Search } from 'lucide-react'
import { api } from './api'

function getDeviceLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Bu tarayıcı konum paylaşımını desteklemiyor. Yer adı veya bağlantı girebilirsiniz.')); return }
    navigator.geolocation.getCurrentPosition(
      position => resolve({ lat: +position.coords.latitude.toFixed(6), lng: +position.coords.longitude.toFixed(6) }),
      error => reject(new Error(error.code === 1
        ? 'Konum izni verilmedi. Tarayıcı ayarlarından izin verebilir veya yer adıyla arayabilirsiniz.'
        : 'Konum alınamadı. Yer adıyla arayabilir veya bağlantı girebilirsiniz.')),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 },
    )
  })
}

/** Text field for a starting point: type a place name and search, use the device location, or paste a link.
 * The device location is offered only where it can be the user's own point (allowLocate).
 * In a list of people the label is only read out (compact); `field` goes to the text field, e.g. its id. */
export function PlacePicker({ label, value, place, onChange, onPick, disabled, allowLocate = true, compact = false, field }) {
  const [results, setResults] = useState(null)
  const [working, setWorking] = useState('')
  const [notice, setNotice] = useState('')
  const [said, setSaid] = useState('')  // what the screen shows anyway, for a screen reader
  const list = useRef(null), searchButton = useRef(null)
  const turn = useRef(0)  // an answer about a text that is no longer there is dropped
  // The hits must not open behind the bar at the bottom.
  useEffect(() => { if (results?.length) list.current.scrollIntoView({ block: 'nearest' }) }, [results])
  function forget() { turn.current += 1; setResults(null); setNotice(''); setSaid(''); setWorking('') }
  useEffect(() => { if (!value) forget() }, [value])  // emptied from outside, with the search or the session
  async function run(kind, task) {
    if (working) return
    const mine = ++turn.current, current = () => mine === turn.current
    setWorking(kind); setNotice(''); setSaid('')
    try { await task(current) } catch (e) { if (current()) setNotice(e.message) } finally { if (current()) setWorking('') }
  }
  const search = () => run('search', async current => {
    const found = await api.searchPlaces(value)
    if (!current()) return
    setResults(found)
    if (found.length) setSaid(`${found.length} yer bulundu.`)
    else setNotice('Sonuç bulunamadı. Daha ayrıntılı yazmayı deneyin (ör. "Mogan Gölü, Gölbaşı").')
  })
  const locate = () => run('locate', async current => {
    const point = await getDeviceLocation()
    if (!current()) return
    setResults(null)
    onPick({ name: 'Bulunduğum konum', address: '', ...point })
  })
  function pick(item) {
    // The chosen hit goes away. The text field would open the keyboard of a phone, so the button beside it takes the focus.
    searchButton.current.focus()
    forget(); setSaid(`${item.name} seçildi.`); onPick(item)  // a device location still on its way comes too late
  }
  const input = <input aria-label={label} placeholder={compact ? 'Yer adı, link veya koordinat' : 'Ör. Ankara Kalesi ya da harita linki'} value={value} disabled={disabled} maxLength={2048}
    onChange={e => { onChange(e.target.value); forget() }}
    onKeyDown={e => { if (e.key === 'Enter' && value.trim().length >= 2) { e.preventDefault(); void search() } }} {...field} />
  return <div className="place-picker">
    {!compact && <span className="field-label" aria-hidden="true">{label}</span>}
    <div className={allowLocate ? 'place-field with-locate' : 'place-field'}>
      {input}
      <button ref={searchButton} type="button" aria-label="Ara" title="Ara" disabled={disabled || value.trim().length < 2} aria-disabled={Boolean(working) || undefined} onClick={search}>
        {working === 'search' ? <Loader2 size={20} className="spin" aria-hidden="true" /> : <Search size={20} aria-hidden="true" />}
      </button>
      {allowLocate && <button type="button" aria-label="Konumum" title="Konumum" disabled={disabled} aria-disabled={Boolean(working) || undefined} onClick={locate}>
        {working === 'locate' ? <Loader2 size={20} className="spin" aria-hidden="true" /> : <LocateFixed size={20} aria-hidden="true" />}
      </button>}
    </div>
    {place && <small className="place-chosen">Seçilen: {place}</small>}
    {results?.length > 0 && <ul className="place-results" ref={list} aria-label="Yer arama sonuçları">
      {results.map((item, i) => <li key={i}><button type="button" onClick={() => pick(item)}>
        <strong>{item.name}</strong>{item.address && item.address !== item.name && <span>{item.address}</span>}
      </button></li>)}
      <li className="place-attribution">Google Maps</li>
    </ul>}
    <small className={notice ? 'place-notice' : 'sr-only'} role="status">{notice || said}</small>
  </div>
}

const weightOptions = [[0.5, 'Düşük'], [1, 'Normal'], [1.5, 'Yüksek'], [2, 'Çok yüksek']]
export const weightName = value => weightOptions.find(([v]) => v === Number(value))?.[1] || `${value}×`

/** How much a person counts: places nearer to them rank higher, and their minutes weigh more in fairness. */
export function WeightSelect({ name, value, onChange, disabled }) {
  const current = Number(value ?? 1)
  const options = weightOptions.some(([v]) => v === current) ? weightOptions : [...weightOptions, [current, `${current}×`]].sort((a, b) => a[0] - b[0])
  return <label className="weight-select"><span>Ağırlık</span>
    <select aria-label={`${name} ağırlığı`} value={String(current)} disabled={disabled} onChange={e => onChange(Number(e.target.value))}>
      {options.map(([v, text]) => <option key={v} value={String(v)}>{text}</option>)}
    </select>
  </label>
}
