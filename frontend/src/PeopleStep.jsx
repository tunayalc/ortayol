import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { RoomHost } from './GroupInvite'
import { PlacePicker, WeightSelect, weightName } from './LocationTools'
import { travelModes } from './planner'
import { Segments, Stepper } from './ui'

const modeName = value => travelModes.find(mode => mode.value === value)?.label || ''
export const placeField = index => `place-${index}`
const placeText = ({ name, address }) => !address || address.startsWith(name) ? address || name : `${name}, ${address}`

function TransportSelect({ label, value, onChange, disabled, optional = false }) {
  return <label>{label}
    <select value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      {optional && <option value="">Varsayılan</option>}
      {travelModes.map(mode => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
    </select>
  </label>
}

/** One person: name and place at once, transport and weight behind one small button.
 * A place that was chosen from a list stands there by its name; `value` keeps the point that is sent. */
function PersonRow({ index, person, error, parseError, defaultMode, disabled, onChange }) {
  const [open, setOpen] = useState(false)
  const weight = person.delta_weight ?? 1, transport = modeName(person.travel_mode || defaultMode), both = `${transport} · ${weightName(weight)}`
  const problem = error || parseError, problemId = `${placeField(index)}-problem`
  return <div className="participant-row">
    <div className="person-head">
      <span className="person-num" aria-hidden="true">{index + 1}</span>
      <input className="person-name" aria-label="Ad" placeholder="Ad" value={person.label} maxLength={80} disabled={disabled} onChange={event => onChange({ label: event.target.value })} />
      <button type="button" className="text-button person-more" aria-expanded={open} aria-controls={`person-${index}`} aria-label={`${person.label}, ulaşım ve ağırlık: ${both}`}
        onClick={() => setOpen(!open)}>{weight === 1 ? transport : both}<ChevronDown size={16} aria-hidden="true" /></button>
    </div>
    <PlacePicker compact label="Yer adı, link veya koordinat" allowLocate={index === 0} value={person.place || person.value} disabled={disabled}
      field={{ id: placeField(index), 'aria-invalid': Boolean(problem) || undefined, 'aria-describedby': problem ? problemId : undefined }}
      onChange={value => onChange({ value, place: '' })} onPick={item => onChange({ value: `${item.lat},${item.lng}`, place: placeText(item) })} />
    {problem && <p id={problemId} className="field-problem" role={error ? 'alert' : undefined}>{problem}</p>}
    <div className="person-options" id={`person-${index}`} hidden={!open}>
      <TransportSelect label="Ulaşım" value={person.travel_mode || ''} optional disabled={disabled} onChange={value => onChange({ travel_mode: value })} />
      <WeightSelect name={person.label} value={person.delta_weight} disabled={disabled} onChange={value => onChange({ delta_weight: value })} />
      <p className="hint">Ağırlığı yüksek kişiye yakın yerler öne çıkar; yol süresi adalette daha çok sayılır.</p>
    </div>
  </div>
}

const helpers = {
  manual: 'Herkesin adını ve yerini siz yazarsınız.',
  room: 'Bağlantıyı paylaşın; herkes kendi adını ve yerini girer.',
  sample: 'Örnek kişiler şehirde rastgele yerlere yerleştirilir.',
}

/** Step 2: everybody's starting point, typed here or added by the members of a room. `room` is what the room's part needs, if the server has rooms. */
export function PeopleStep({ mode, onMode, room, people, onPerson, count, onCount, maxCount, transport, onTransport, parsed, problem, busy, accessible, onAccessible, groupNeedsAccess }) {
  const sample = mode === 'sample', inRoom = mode === 'room'
  const defaultTransport = <TransportSelect label={sample ? 'Ulaşım' : 'Varsayılan ulaşım'} value={transport} onChange={onTransport} disabled={busy} />
  const access = <>
    <label className="check-line">
      <input type="checkbox" checked={Boolean(accessible)} disabled={busy} onChange={event => onAccessible(event.target.checked)} />
      <span><strong>Basamaksız erişim gerekli</strong><small>Yalnızca girişi Google'da doğrulanmış mekânlar; toplu taşımada az yürüyüşlü rotalar.</small></span>
    </label>
    {groupNeedsAccess && <p className="hint" role="status">Grupta basamaksız erişim ihtiyacı bildirildi; {accessible ? 'bu ayar açıldı.' : 'bu ayar şu anda kapalı.'}</p>}
  </>
  return <>
    <div className="stack tight">
      <Segments label="Konum girişi" value={mode} onChange={onMode} disabled={busy} options={[['manual', 'Konumları ben gireyim'], ...(room ? [['room', 'Oda kur']] : [])]} />
      <p className="hint">{helpers[mode]}{!inRoom && <> <button type="button" className="link-button" onClick={() => onMode(sample ? 'manual' : 'sample')} disabled={busy}>
        {sample ? 'Kendi konumlarımı gireceğim' : 'Örnek konumlarla dene'}</button></>}</p>
    </div>
    {inRoom ? room && <RoomHost {...room} people={people} defaultMode={transport} disabled={busy} transport={defaultTransport} access={access} /> : <>
      <div className="people-toolbar">
        <Stepper label="Kişi sayısı" min={2} max={maxCount} value={count} disabled={busy} onChange={onCount} />
        {defaultTransport}
      </div>
      <div className="participant-list">
        {people.map((person, index) => sample
          ? <div className="participant-row sample" key={index}>
            <span className="person-num" aria-hidden="true">{index + 1}</span><strong>{person.label}</strong>
            <WeightSelect name={person.label} value={person.delta_weight} disabled={busy} onChange={value => onPerson(index, { delta_weight: value })} />
          </div>
          : <PersonRow key={index} index={index} person={person} defaultMode={transport} disabled={busy} parseError={parsed[index]?.error}
            error={problem?.field === placeField(index) ? problem.text : ''} onChange={change => onPerson(index, change)} />)}
      </div>
      {!sample && <p className="hint">Konumlar yalnızca bu arama için kullanılır, kalıcı kaydedilmez.</p>}
      {access}
    </>}
  </>
}
