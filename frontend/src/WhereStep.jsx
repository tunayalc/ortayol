import { useLayoutEffect, useRef, useState } from 'react'
import { categories, MAX_CATEGORIES } from './catalog'
import { addDays, clock, defaultWindow, MAX_DAYS_AHEAD, stepOptions, turkeyNow, usableSlots, windowProblem } from './meeting'
import { Fold, Segments } from './ui'
import { VenueSheet } from './VenueSheet'

const nameOf = id => categories.find(item => item.id === id)?.label || id
const common = ['cafe', 'restaurant', 'park', 'cinema', 'shopping_mall', 'museum']

/** One type always stays chosen, and never more than the search takes. */
function toggled(chosen, id) {
  if (chosen.includes(id)) return chosen.length > 1 ? chosen.filter(item => item !== id) : chosen
  return chosen.length < MAX_CATEGORIES ? [...chosen, id] : chosen
}

/** Shows as many chips as two lines hold. The rest is hidden for everybody and waits behind "Tüm türler". */
function useTwoLines(list, content) {
  const [fitting, setFitting] = useState(Infinity)
  useLayoutEffect(() => {
    function measure() {
      const chips = [...list.current.children]
      chips.forEach(chip => { chip.hidden = false })
      const third = [...new Set(chips.map(chip => chip.offsetTop))][2]
      const count = third === undefined ? chips.length : chips.findIndex(chip => chip.offsetTop === third)
      chips.forEach((chip, index) => { chip.hidden = index >= count })
      setFitting(count)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [content])
  return fitting
}

function VenueTypes({ chosen, onChange, disabled, visible, onAll }) {
  const list = useRef(null)
  // The chosen types stand first, but a chip never moves away under the finger that tapped it.
  const [first, setFirst] = useState(chosen)
  const shown = [...new Set([...first, ...common])]
  if (chosen.some(id => !shown.includes(id))) setFirst(chosen)
  const fitting = useTwoLines(list, `${shown.join()} ${visible}`)
  const unseen = chosen.filter(id => shown.indexOf(id) >= fitting).length
  return <div className="venue-types" role="group" aria-label="Mekân türü">
    <div className="field-row"><span className="field-label">Mekân türü <span className="venue-count">{chosen.length}/{MAX_CATEGORIES}</span></span>
      <button type="button" className="text-button" aria-haspopup="dialog" onClick={onAll}>Tüm türler{unseen > 0 && ` (+${unseen} seçili)`}</button></div>
    <div className="chips" ref={list}>{shown.map(id => <button key={id} type="button" className="chip" aria-pressed={chosen.includes(id)}
      disabled={disabled || (!chosen.includes(id) && chosen.length >= MAX_CATEGORIES)} onClick={() => onChange(toggled(chosen, id))}>{nameOf(id)}</button>)}</div>
  </div>
}

/** A window of possible hours. The server compares them; here only what cannot be sent is explained. */
function MeetingTime({ value, onChange, disabled, cities, hasResults, comparesHours }) {
  const now = turkeyNow(), problem = windowProblem(value, now), today = value?.date === now.date
  const set = (key, next) => onChange({ ...value, [key]: next })
  const field = key => ({ id: `window-${key}`, disabled, 'aria-invalid': problem?.field === key || undefined, 'aria-describedby': problem?.field === key ? 'window-problem' : undefined })
  const skipped = value && !problem && today && usableSlots(value, now)[0] !== value.start
  return <div className="meeting-time">
    <span className="field-label" aria-hidden="true">Buluşma saati</span>
    <Segments label="Buluşma saati" value={Boolean(value)} disabled={disabled} options={[[false, 'Saat fark etmez'], [true, 'Saat aralığı seç']]}
      onChange={chosen => onChange(chosen ? value || defaultWindow() : null)} />
    {!value && <p className="hint">Gün ve saat aralığı verirseniz herkese uygun buluşma saati de önerilir.</p>}
    {value && <>
      <div className="window-fields">
        <label className="whole">Gün<input type="date" min={now.date} max={addDays(now.date, MAX_DAYS_AHEAD)} value={value.date} {...field('date')} onChange={e => set('date', e.target.value)} /></label>
        <label>En erken<input type="time" min={today ? clock(now.minutes) : undefined} value={value.start} {...field('start')} onChange={e => set('start', e.target.value)} /></label>
        <label>En geç<input type="time" value={value.end} {...field('end')} onChange={e => set('end', e.target.value)} /></label>
        {problem && <p className="field-problem whole" id="window-problem" role="alert">{problem.text}</p>}
        <label className="window-step whole">Denenecek saatler<select value={value.step_minutes} {...field('step')} onChange={e => set('step_minutes', Number(e.target.value))}>
          {stepOptions.map(([step, label]) => <option key={step} value={step}>{label}</option>)}</select></label>
      </div>
      {skipped && <p className="hint">Bugünün geçen saatleri denenmez; ilk seçenek {usableSlots(value, now)[0]}.</p>}
      <p className="hint">Ortayol bu saatleri dener ve her mekân için en uygununu önerir.</p>
      <Fold title="Nasıl çalışır?">
        <p>{cities.length > 0 ? `Saat önerisi, toplu taşımanın açık sefer verisi olan şehirlerde çıkar: ${cities.join(', ')}.` : 'Saat önerisi yalnızca açık sefer verisi olan şehirlerde çıkar.'}</p>
        <p>Arama yapıldıktan sonra aralığı açmak veya kapatmak yeni arama gerektirir{comparesHours ? '; saatleri değiştirmek gerektirmez' : ''}.</p>
      </Fold>
    </>}
    {!value && hasResults && <p className="hint">Saat aralığı seçmek yeni arama gerektirir.</p>}
  </div>
}

/** Step 1: the city, the kinds of place and, if wanted, the hours. */
export function WhereStep({ form, onChange, busy, visible, problem, venuesOpen, onVenues, onCloseVenues, ...time }) {
  const types = { chosen: form.categories, onChange: chosen => onChange('categories', chosen), disabled: busy }
  const cityProblem = problem?.field === 'city' ? problem.text : ''
  return <div className="columns">
    <div className="stack">
      <label>Şehir<input id="city" maxLength={80} value={form.city} aria-invalid={Boolean(cityProblem) || undefined}
        aria-describedby={cityProblem ? 'city-problem' : undefined} onChange={event => onChange('city', event.target.value)} /></label>
      {cityProblem && <p className="field-problem" id="city-problem" role="alert">{cityProblem}</p>}
      <VenueTypes {...types} visible={visible} onAll={onVenues} />
    </div>
    <MeetingTime {...time} value={form.time_window} onChange={value => onChange('time_window', value)} disabled={busy} />
    <VenueSheet open={venuesOpen} onClose={onCloseVenues} title="Mekân türleri" limit={MAX_CATEGORIES} chosen={form.categories} disabled={busy}
      hint={`En fazla ${MAX_CATEGORIES} tür seçebilirsiniz. Arama hepsini birlikte kapsar.`} count={`${form.categories.length}/${MAX_CATEGORIES} seçili`}
      onToggle={id => types.onChange(toggled(form.categories, id))} />
  </div>
}

export const placeSummary = ({ city, categories: chosen }) =>
  [city.trim(), nameOf(chosen[0]) + (chosen.length > 1 ? ` +${chosen.length - 1}` : '')].filter(Boolean).join(' · ')
