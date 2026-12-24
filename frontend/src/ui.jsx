import { useContext, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CalendarPlus, CheckCircle2, ChevronDown, Loader2, Minus, Plus, X } from 'lucide-react'
import { saveCalendar } from './calendar'
import { categoryNames } from './catalog'
import { featureNames } from './meeting'
import { Trail } from './trail'
import { VenueSheet } from './VenueSheet'

export const emptyConditions = () => ({ budget_limit: null, excluded_categories: [], required_features: [] })

export function StatusNotice({ kind = 'info', children }) {
  const Icon = kind === 'loading' ? Loader2 : kind === 'success' ? CheckCircle2 : AlertCircle
  return <div className={`status-notice status-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
    <Icon size={18} aria-hidden="true" className={kind === 'loading' ? 'spin' : ''} /><div>{children}</div>
  </div>
}

/** `place` is a result or a room's choice; there is nothing to add without an agreed time. */
export function CalendarButton({ place }) {
  return place.meeting_at ? <button type="button" className="secondary" aria-label={`Takvime ekle: ${place.name}`} onClick={() => saveCalendar(place)}><CalendarPlus size={16} aria-hidden="true" /> Takvime ekle</button> : null
}

/** − / + instead of a number field: no half-typed value ever reaches the form. The buttons stay focusable at the limits. */
export function Stepper({ label, value, min, max, onChange, disabled = false }) {
  const move = delta => { const next = Math.min(max, Math.max(min, value + delta)); if (!disabled && next !== value) onChange(next) }
  return <div className="stepper" role="group" aria-label={label}>
    <span aria-hidden="true">{label}</span>
    <div>
      <button type="button" className="secondary" aria-label={`${label}: azalt`} aria-disabled={disabled || value <= min} onClick={() => move(-1)}><Minus size={18} aria-hidden="true" /></button>
      <output aria-live="polite">{value}</output>
      <button type="button" className="secondary" aria-label={`${label}: artır`} aria-disabled={disabled || value >= max} onClick={() => move(1)}><Plus size={18} aria-hidden="true" /></button>
    </div>
  </div>
}

/** A closed row that opens in place; the note says in short what is inside. `rowId` lets the row itself take the focus. */
export function Fold({ title, note, icon: Icon, className = '', rowId, children, ...rest }) {
  return <details className={`fold ${className}`} {...rest}>
    <summary id={rowId}>{Icon && <Icon size={20} aria-hidden="true" />}<span className="fold-title">{title}</span>{note && <span className="fold-note">{note}</span>}
      <ChevronDown size={18} className="fold-arrow" aria-hidden="true" /></summary>
    <div className="fold-body">{children}</div>
  </details>
}

/** Two or more choices side by side, one of them chosen. */
export function Segments({ label, options, value, onChange, disabled = false }) {
  return <div className="segments" role="group" aria-label={label}>
    {options.map(([id, name]) => <button key={String(id)} type="button" aria-pressed={value === id} disabled={disabled} onClick={() => onChange(id)}>{name}</button>)}
  </div>
}

export function ConditionsSummary({ value = emptyConditions() }) {
  const budget = value.budget_limit
  const unverified = (value.required_features || []).filter(id => id !== 'accessible')
  if (!budget && !value.excluded_categories?.length && !value.required_features?.length) return null
  return <div className="condition-summary">
    {budget && <p><strong>{budget.scope === 'group' ? 'Tüm grup için toplam' : 'Kişi başına'} {Number(budget.amount).toLocaleString('tr-TR')} TL</strong> - Fiyat verisiyle doğrulanması gerekiyor.</p>}
    {value.excluded_categories?.length > 0 && <p>Hariç: {value.excluded_categories.map(id => categoryNames[id]).join(', ')}</p>}
    {value.required_features?.includes('accessible') && <p>Zorunlu: {featureNames.accessible}. Google'da doğrulanmış girişi olan mekânlar gösterilir.</p>}
    {unverified.length > 0 && <p>Zorunlu: {unverified.map(id => featureNames[id]).join(', ')}. Kaynakta doğrulanamıyor.</p>}
  </div>
}

/** The kinds of place that must not come up: here only the chosen ones, all of them in a sheet.
 * The sheet stands outside the form, because the drafts around the editor are read out whenever something in them changes. */
function ExcludedVenues({ chosen, onChange, prefix, disabled }) {
  const { sheet, go, close } = useContext(Trail)
  const id = useId(), opener = useRef(null)
  const toggle = venue => onChange(chosen.includes(venue) ? chosen.filter(item => item !== venue) : [...chosen, venue])
  return <div role="group" aria-label={`${prefix}Hariç tutulan mekânlar`}>
    <div className="field-row"><span className="field-label">İstemediğiniz mekân türleri</span>
      <button type="button" className="text-button" ref={opener} aria-haspopup="dialog" onClick={() => go({ sheet: id })}>{chosen.length ? 'Değiştir' : 'Tür seç'}</button></div>
    {chosen.length > 0 && <div className="chips">{chosen.map(venue => <button type="button" className="chip" key={venue} aria-label={`${categoryNames[venue]} olmasın: kaldır`}
      onClick={() => { toggle(venue); opener.current.focus() }}>{categoryNames[venue]} olmasın <X size={16} aria-hidden="true" /></button>)}</div>}
    {createPortal(<VenueSheet open={sheet === id} onClose={close} title="İstemediğiniz mekân türleri" hint="Seçtiğiniz türdeki mekânlar önerilmez." count={`${chosen.length} seçili`}
      chosen={chosen} onToggle={toggle} disabled={disabled} nameOf={label => `${label} olmasın`} />, document.body)}
  </div>
}

export function ConditionsEditor({ value = emptyConditions(), onChange, prefix = '', disabled = false }) {
  const change = patch => onChange({ ...emptyConditions(), ...value, ...patch })
  const budget = value.budget_limit
  return <fieldset className="conditions-editor" disabled={disabled}>
    <legend>{prefix}Kesin koşullar</legend>
    <div className="conditions-money">
      <label>{prefix}TL bütçesi<input type="number" min="1" max="10000000" placeholder="Sınır yok" value={budget?.amount ?? ''}
        onChange={e => change({ budget_limit: e.target.value === '' ? null : { amount: Number(e.target.value), scope: budget?.scope || 'group', currency: 'TRY' } })} /></label>
      <label>{prefix}Bütçenin kapsamı<select aria-label={`${prefix}Bütçenin kapsamı`} value={budget?.scope || 'group'} disabled={!budget || disabled}
        onChange={e => change({ budget_limit: { ...budget, scope: e.target.value } })}>
        <option value="group">Tüm grup için toplam</option><option value="per_person">Kişi başına</option>
      </select></label>
    </div>
    <ExcludedVenues prefix={prefix} disabled={disabled} chosen={value.excluded_categories || []} onChange={excluded => change({ excluded_categories: excluded })} />
    {value.required_features?.map(id => <label className="check-line" key={id}><input type="checkbox" checked
      onChange={() => change({ required_features: value.required_features.filter(item => item !== id) })} />{featureNames[id]} zorunlu</label>)}
    <ConditionsSummary value={{ ...value, excluded_categories: [] }} />
  </fieldset>
}
