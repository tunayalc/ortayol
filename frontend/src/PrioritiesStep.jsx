import { useState } from 'react'
import { CheckCircle2, Leaf, Loader2, Play, RefreshCcw, Scale, SlidersHorizontal, Sparkles, UsersRound } from 'lucide-react'
import { describeChanges, levelOf, needsNewSearch, priorityLevels, wishSettings, withPriority } from './meeting'
import { share } from './labels'
import { ConditionsEditor, ConditionsSummary, Fold, Segments, StatusNotice, Stepper } from './ui'

export const criteriaProfiles = [
  { id: 'balanced', label: 'Dengeli', helper: 'Hepsi eşit önemde', weights: { rating: 34, cost: 33, proximity: 33 } },
  { id: 'rating', label: 'Puan öncelikli', helper: 'İyi puanlı yerler', weights: { rating: 60, cost: 20, proximity: 20 } },
  { id: 'cost', label: 'Fiyat öncelikli', helper: 'Uygun fiyatlı yerler', weights: { rating: 20, cost: 60, proximity: 20 } },
  { id: 'proximity', label: 'Yakınlık öncelikli', helper: 'Kişilere yakın yerler', weights: { rating: 20, cost: 20, proximity: 60 } },
]
const criteria = [['rating', 'Mekân puanı'], ['cost', 'Fiyat uygunluğu'], ['proximity', 'Kişilere yakınlık']]

function shares(weights) {
  const total = Object.values(weights).reduce((sum, value) => sum + Number(value || 0), 0)
  return Object.fromEntries(Object.entries(weights).map(([key, value]) => [key, total > 0 ? Number(value || 0) / total : 0]))
}

const extras = [
  ['fairness', 'Herkese adil yol süresi', 'En uzun yolu kısaltır, süreleri dengeler.', Scale],
  ['carbon', 'Düşük karbon', 'Grubun toplam CO₂ salımı düşük yerleri öne çıkarır.', Leaf],
]

function MobilityChoices({ value, onChange, disabled }) {
  return <div className="card mobility-choices">
    {extras.map(([key, title, helper, Icon]) => <div className="mobility-row" key={key}>
      <Icon size={20} aria-hidden="true" /><div><strong>{title}</strong><small>{helper}</small></div>
      <Segments label={title} options={priorityLevels} value={levelOf(value[key])} disabled={disabled} onChange={level => onChange(current => withPriority(current, key, level))} />
    </div>)}
    {Math.max(value.fairness, value.carbon) >= 50 && <p className="hint">Biri “Çok önemli” iken diğeri en fazla “Önemli” olabilir.</p>}
    <label className="mobility-row crowd-toggle"><UsersRound size={20} aria-hidden="true" />
      <span><strong>Kalabalık saatlerden kaçın</strong><small>Saat aralığı seçtiyseniz toplu taşımanın genelde yoğun olduğu saatler geriye düşer; canlı veri değildir.</small></span>
      <input type="checkbox" checked={Boolean(value.avoid_crowds)} disabled={disabled} onChange={event => onChange(current => ({ ...current, avoid_crowds: event.target.checked }))} />
    </label>
  </div>
}

const connection = {
  ready: 'Hazır',
  configured: 'Anahtar tanımlı; bağlantı henüz doğrulanmadı',
  model_missing: 'Seçilen model Ollama’da bulunamadı',
  unreachable: 'Ollama bağlantısı kurulamadı',
  timeout: 'Bağlantı zaman aşımına uğradı',
  unconfigured: 'Model bağlantısı yapılandırılmamış',
  disabled: 'Yapay zekâ kapalı',
  backend_unreachable: 'Uygulama servisine ulaşılamadı',
}
const between = (value, low, high) => Number.isFinite(Number(value)) && value >= low && value <= high

/** Why the draft cannot be applied yet is shown beside its fields; here only whether it can. */
function applicable({ criterion_weights: weights, participant_proximity_weights: people, min_rating: rating, max_duration_minutes: longest, questions }, participants) {
  const values = Object.values(weights)
  return values.reduce((sum, value) => sum + Number(value || 0), 0) > 0 && values.every(value => between(value, 0, 100)) &&
    participants.every(person => between(people[person.id], 0.5, 2)) &&
    (rating === null || between(rating, 0, 5)) && (longest === null || longest >= 1) && !questions?.length
}

/** What the wish would change, in plain lines, to accept, correct or drop. */
function Suggestion({ value, onChange, participants, form, hasResults, reusesRoutes, googleConfigured, canFind, busy, onApply, onDiscard }) {
  const next = applicable(value, participants) ? wishSettings(value, form) : null
  const changes = next ? describeChanges(form, next, participants) : []
  const newSearch = Boolean(next && needsNewSearch(form, next)) && hasResults
  const normalized = shares(value.criterion_weights)
  const set = patch => onChange(current => ({ ...current, ...patch }))
  const optional = event => event.target.value === '' ? null : Number(event.target.value)
  return <div className="assistant-review" aria-live="polite">
    <strong>Önerilen değerler</strong>
    {value.questions?.map(question => <StatusNotice key={question}>{question}</StatusNotice>)}
    {changes.length > 0 ? <ul className="change-list" aria-label="Uygulanırsa değişecekler">{changes.map(line => <li key={line}>{line}</li>)}</ul>
      : next && <p className="hint">Bu istek mevcut ayarlarınızı değiştirmiyor.</p>}
    <Fold title="Değerleri düzenle">
      <ConditionsEditor prefix="Önerilen " value={value.conditions} onChange={conditions => set({ conditions })} />
      <div className="field-grid">
        {criteria.map(([key, label]) => <label key={key}>{label} ({share(normalized[key])})
          <input type="number" min="0" max="100" step="1" value={value.criterion_weights[key]} onChange={event => set({ criterion_weights: { ...value.criterion_weights, [key]: Number(event.target.value) } })} /></label>)}
        {participants.map(person => <label key={person.id}>{person.label} yakınlığı
          <input type="number" min="0.5" max="2" step="0.1" value={value.participant_proximity_weights[person.id]}
            onChange={event => set({ participant_proximity_weights: { ...value.participant_proximity_weights, [person.id]: Number(event.target.value) } })} /></label>)}
        <label>En az puan<input type="number" min="0" max="5" step="0.1" placeholder="Yok" value={value.min_rating ?? ''} onChange={event => set({ min_rating: optional(event) })} /></label>
        <label>En fazla süre (dk)<input type="number" min="1" step="1" placeholder="Yok" value={value.max_duration_minutes ?? ''} onChange={event => set({ max_duration_minutes: optional(event) })} /></label>
      </div>
    </Fold>
    {Object.values(value.criterion_weights).every(weight => !(weight > 0)) && <p className="warning">En az bir kriter ağırlığı sıfırdan büyük olmalıdır.</p>}
    {value.warnings.map((warning, index) => <p className="warning" key={index}>{warning}</p>)}
    <div className="action-row">
      <button type="button" className="primary" onClick={() => onApply(true)} disabled={busy || !next || !canFind}><Play size={16} aria-hidden="true" /> {newSearch ? 'Uygula ve yeniden ara' : 'Uygula ve mekânları bul'}</button>
      <button type="button" className="secondary" onClick={() => onApply(false)} disabled={busy || !next}><CheckCircle2 size={16} aria-hidden="true" /> Değerleri uygula</button>
      <button type="button" className="secondary" onClick={onDiscard} disabled={busy}>Vazgeç</button>
    </div>
    <p className="hint">Konumlar modele gönderilmez. {newSearch ? 'Bu değişiklik yeni arama gerektirir; uygulayınca eski sonuçlar kaldırılır.' : reusesRoutes ? 'Mevcut rotalar kullanılır; yeni Google isteği gönderilmez.' : googleConfigured ? 'Yeni mekân ve rota araması Google API kullanım ücreti doğurabilir.' : 'Google bağlantısı doğrulanmadan gerçek Google sonucu gösterilmez.'}</p>
  </div>
}

/** A wish in the visitor's own words. It only ever becomes a proposal. */
function Assistant({ health, checking, onCheck, wishesByRule, text, onText, keep, onKeep, interpreting, onInterpret, busy, suggestion, ...review }) {
  const modelReady = health?.ai_ready === true || health?.ai_status === 'configured'
  const available = modelReady || wishesByRule  // fixed rules read the common wishes without the model
  const [open, setOpen] = useState(() => Boolean(text))
  return <Fold className="card" rowId="wish" icon={Sparkles} title="Kendi cümlenizle anlatın" note="İsteğe bağlı" open={open || Boolean(suggestion) || interpreting} onToggle={event => setOpen(event.currentTarget.open)}>
    {!available && <div className="status-notice" role="status">
      <div>{health ? 'Bu özellik şu anda kullanılamıyor; yukarıdaki seçeneklerle devam edebilirsiniz.' : 'Bağlantı kontrol ediliyor…'}</div>
      <button type="button" className="secondary" title={connection[health?.ai_status] || 'Bağlantı kontrol ediliyor'} onClick={onCheck} disabled={checking || busy}>
        {checking ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <RefreshCcw size={16} aria-hidden="true" />} Yeniden dene</button>
    </div>}
    {!modelReady && available && <p className="hint">Yapay zekâ şu anda kapalı. Buluşma saati, adil yol, düşük karbon ve basamaksız erişim istekleri yine de anlaşılır.</p>}
    <label>İsteğiniz<textarea value={text} onChange={event => onText(event.target.value)} maxLength={500} disabled={!available || busy}
      placeholder="Örn. Cumartesi öğleden sonra buluşalım, herkes eşit yol gitsin, çevreci olsun." /></label>
    <p className="hint">Yazdığınızdan bir öneri çıkar; uygulamadan önce siz onaylarsınız.</p>
    <label className="check-line"><input type="checkbox" checked={keep} onChange={event => onKeep(event.target.checked)} />Seçtiğim koşulları koru</label>
    <button type="button" className="secondary" onClick={onInterpret} disabled={!available || busy || text.trim().length < 5} aria-disabled={interpreting || undefined}>
      {interpreting ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}{interpreting ? 'Öneri hazırlanıyor' : 'Öneri oluştur'}</button>
    {interpreting && <StatusNotice kind="loading">İsteğiniz yorumlanıyor; mevcut ayarlar korunuyor.</StatusNotice>}
    {suggestion && <Suggestion value={suggestion} busy={busy} {...review} />}
  </Fold>
}

/** Limits and exact weights for the few who want them. */
function Details({ weights, onWeight, minRating, onMinRating, maxDuration, onMaxDuration, count, onCount, maxCount, conditions, onConditions, places, costs, onCost, busy }) {
  const normalized = shares(weights)
  const limits = [minRating !== '' && `en az ${minRating} puan`, maxDuration !== '' && `en fazla ${maxDuration} dk`].filter(Boolean).join(', ')
  return <Fold className="card" icon={SlidersHorizontal} title="Ayrıntılı ayarlar" note={limits || `${count} öneri`}>
    <div className="field-grid">{criteria.map(([key, label]) => <label key={key}>{label}: {weights[key]} (etkin {share(normalized[key])})
      <input type="range" min="0" max="100" value={weights[key]} disabled={busy} onChange={event => onWeight(key, Number(event.target.value))} /></label>)}</div>
    <div className="field-grid" role="group" aria-label="Sonuç filtreleri">
      <label>En az puan<input type="number" min="0" max="5" step="0.1" placeholder="Sınır yok" value={minRating} onChange={event => onMinRating(event.target.value)} /></label>
      <label>En fazla süre (dk)<input type="number" min="1" step="1" placeholder="Sınır yok" value={maxDuration} onChange={event => onMaxDuration(event.target.value)} /></label>
      <Stepper label="Öneri sayısı" min={1} max={maxCount} value={count} disabled={busy} onChange={onCount} />
    </div>
    <Fold title="Kesin koşullar ve TL bütçesi">
      <ConditionsEditor value={conditions} onChange={onConditions} disabled={busy} />
      {conditions.budget_limit && places.length > 0 && <fieldset className="conditions-editor" disabled={busy}>
        <legend>Adayların kişi başı maliyeti</legend>
        <p className="hint">Google fiyat seviyesi TL tutarı değildir. Girdiğiniz tutarlar kullanıcı beyanıdır; gerçek fiyat doğrulaması sayılmaz.</p>
        <div className="field-grid">{places.map(place => <label key={place.id}>{place.name} (TL/kişi)
          <input aria-label={`${place.name} kişi başı TL`} type="number" min="0" max="10000000" placeholder="Bilinmiyor" value={costs[place.id] ?? ''} onChange={event => onCost(place.id, event.target.value)} /></label>)}</div>
      </fieldset>}
    </Fold>
  </Fold>
}

/** Step 3: what counts most. The defaults are good, so this step can be skipped. */
export function PrioritiesStep({ profile, onProfile, mobility, onMobility, details, assistant, busy }) {
  // A profile sorts the results at once. Its button stays enabled meanwhile, so that it keeps the focus.
  return <>
    <div className="profile-control" role="group" aria-label="Seçim kriteri profili">
      {criteriaProfiles.map(({ id, label, helper }) => <button key={id} type="button" className={profile === id ? 'active' : ''} aria-pressed={profile === id} aria-disabled={busy || undefined} onClick={() => { if (!busy) onProfile(id) }}>
        <strong>{label}</strong><span>{helper}</span></button>)}
    </div>
    <MobilityChoices value={mobility} onChange={onMobility} disabled={busy} />
    <ConditionsSummary value={details.conditions} />
    <div className="columns">
      <Assistant {...assistant} busy={busy} />
      <Details {...details} busy={busy} />
    </div>
  </>
}
