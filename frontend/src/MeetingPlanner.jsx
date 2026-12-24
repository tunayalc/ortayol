import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Check, Clock3, MapPin, Sparkles, Trash2, Users, X } from 'lucide-react'
import { api } from './api'
import { emptyBrief, planInterests, planOptions } from './planner'
import { carriedSettings } from './meeting'
import { Sheet } from './Sheet'
import { ActionBar, Step, StepBar } from './steps'
import { ConditionsEditor, ConditionsSummary, Fold, StatusNotice } from './ui'

// The server's questions, by the field that answers them.
const isCity = question => /hangi şehir/i.test(question), isCount = question => /kaç kişi|en fazla \d+ kişi/i.test(question)
const optionNames = { budget: 'Bütçe tercihi', environment: 'Ortam', pace: 'Tempo' }

/** Ideas for what to do together, in two steps of the same page: the facts, then the plans. `bar` is the page's place for the action bar. */
export default function MeetingPlanner({ active, step, sheet, go, onClose, onFocus, bar, maxParticipants, available, onTransfer, transferring }) {
  const [text, setText] = useState('')
  const [brief, setBrief] = useState({ ...emptyBrief })
  const [proposal, setProposal] = useState(null)
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(null)
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [contextMode, setContextMode] = useState('continue')
  const version = useRef(0)
  const lock = useRef('')
  const requestSequence = useRef(0)
  const watching = useRef(active)
  watching.current = active
  const disabled = Boolean(busy === 'recommend' || transferring)

  function clear() {
    version.current += 1
    requestSequence.current += 1; lock.current = ''; setBusy('')
    setText(''); setBrief({ ...emptyBrief }); setProposal(null); setResult(null)
    setSelected(null); setPending(null); setError('')
    setContextMode('continue')
  }
  useEffect(() => {
    const timer = setTimeout(clear, 2 * 60 * 60 * 1000)
    return () => clearTimeout(timer)
  }, [text, brief])

  function update(key, value) {
    version.current += 1
    setBrief(current => ({ ...current, [key]: value }))
    setProposal(null); setResult(null); setSelected(null); setError('')
  }
  // These keys exist in the plan only when the server sent them; a server without them refuses the names.
  function clearCarried() {
    version.current += 1
    setBrief(({ mobility: _mobility, accessible: _accessible, time_window: _window, ...rest }) => rest)
    setProposal(null); setResult(null); setSelected(null); setError('')
  }
  async function run(kind) {
    if (lock.current && !(kind === 'recommend' && lock.current === 'interpret')) return
    version.current += 1
    const request = ++requestSequence.current
    lock.current = kind; setBusy(kind); setError('')
    if (kind === 'interpret') setProposal(null)
    else onFocus('action-bar')  // its button is locked meanwhile
    const current = version.current
    try {
      await api.runtimeConfig()
      if (kind === 'interpret') {
        const next = await api.interpretPlan({ text, current: brief, context_mode: contextMode,
          context_revision: String(current), offered_plan_ids: result?.plans.map(plan => plan.id) || [], selected_plan_id: selected })
        if (current === version.current) setProposal(next)
      } else {
        const next = await api.recommendPlans(brief)
        if (current !== version.current) return
        setResult(next); setSelected(null)
        if (watching.current) showAnswer(next)
      }
    } catch (cause) { if (current === version.current) setError(cause.message) }
    finally { if (request === requestSequence.current) { lock.current = ''; setBusy('') } }
  }
  /** Plans open by themselves; when the server asks for something first, its field is next. */
  function showAnswer({ plans, questions }) {
    if (plans.length) { go({ step: 'plans' }); onFocus('plans-heading'); return }
    go({ step: 'plan' })
    if (questions.some(isCity)) onFocus('plan-city')
    else if (questions.some(isCount)) onFocus('plan-count')
  }
  function review(next) { setPending(next); go({ sheet: 'transfer' }) }
  async function transfer() {
    try { await onTransfer(pending) }  // it opens the search, which also takes this sheet away
    catch (cause) { setError(cause.message); onClose() }
  }

  const questions = result && !result.plans.length ? result.questions : []
  const askCity = questions.find(isCity), askCount = questions.find(isCount), others = questions.filter(question => !isCity(question) && !isCount(question))
  const steps = [
    { id: 'plan', name: 'Bilgiler', ready: Boolean(brief.city.trim() && brief.group_size), value: [brief.city.trim(), brief.group_size && `${brief.group_size} kişi`].filter(Boolean).join(' · ') },
    { id: 'plans', name: 'Planlar', ready: Boolean(result?.plans.length), value: result?.plans.length ? `${result.plans.length} plan` : '', state: result?.plans.length ? '' : 'henüz plan yok' },
  ]

  const message = error ? <StatusNotice kind="error">{error}</StatusNotice> : others.length > 0 && <StatusNotice>{others.join(' ')}</StatusNotice>
  const suggest = (step === 'plan' || !result) && <button type="button" className="primary" disabled={disabled} onClick={() => run('recommend')}><Sparkles size={18} aria-hidden="true" /> {busy === 'recommend' ? 'Planlar hazırlanıyor…' : 'Plan öner'}</button>
  // The question is drawn between the name and the field; the name that is read out stays the same.
  const asked = (name, question, id) => ({ 'aria-label': name, 'aria-invalid': Boolean(question) || undefined, 'aria-describedby': question ? id : undefined })

  return <section hidden={!active} className="meeting-planner" aria-label="Buluşma planı">
    <StepBar label="Plan adımları" steps={steps} current={step} onStep={next => go({ step: next })} />

    <Step id="plan" current={step} title="Birlikte ne yapalım?"
      action={<button type="button" className="text-button" aria-label="Planı temizle" disabled={disabled} onClick={clear}><Trash2 size={16} aria-hidden="true" /> Temizle</button>}>
      <Fold className="card plan-story" rowId="plan-wish" icon={Sparkles} title="Kendi cümlenizle anlatın" note="İsteğe bağlı">
        <label>Konuşma bağlamı<select value={contextMode} onChange={e => { version.current += 1; setContextMode(e.target.value); setProposal(null) }}>
          <option value="continue">Bu planı düzenle</option><option value="new">Yeni bir buluşma</option></select></label>
        <label>Buluşmayı anlat<textarea rows={4} maxLength={1200} disabled={disabled} value={text} onChange={event => { version.current += 1; setText(event.target.value); setProposal(null) }}
          placeholder="Ankara, Gölbaşı'nda yaşıyorum. Üç arkadaş iki saatliğine buluşacağız; sakin ve ekonomik bir şeyler yapalım." /></label>
        <p className="hint">Metin sunucudaki Llama ile işlenir; tam adres veya iletişim bilgisi yazmayın.</p>
        <button type="button" className="secondary" disabled={disabled || text.trim().length < 5 || !available} aria-disabled={busy === 'interpret' || undefined} onClick={() => run('interpret')}><Sparkles size={16} aria-hidden="true" /> {busy === 'interpret' ? 'Yorumlanıyor…' : 'Anlattıklarımdan taslak çıkar'}</button>
        {busy === 'interpret' && <StatusNotice kind="loading">Taslak yorumlanıyor. Mevcut bilgiler henüz değişmedi.</StatusNotice>}
        {!available && <p className="hint">Llama şu anda hazır değil. Buluşma bilgileriyle plan oluşturabilirsiniz.</p>}
        {proposal && <div className="planner-proposal" role="status"><h3>Taslağı incele</h3>
          <p>{proposal.brief.city || 'Şehir belirtilmedi'}{proposal.brief.area ? `, ${proposal.brief.area}` : ''}, {proposal.brief.group_size ?? '?'} kişi, {proposal.brief.duration_minutes} dk</p>
          <p>{Object.keys(optionNames).map(key => planOptions[key].find(([id]) => id === proposal.brief[key])?.[1]).join(', ')}</p>
          <p>{proposal.brief.interests.map(id => planInterests.find(([key]) => key === id)?.[1]).join(', ') || 'İlgi alanı belirtilmedi'}</p>
          {proposal.selected_plan_id && <p>Seçilecek plan: {result?.plans.find(plan => plan.id === proposal.selected_plan_id)?.title}</p>}
          <div className="field-grid">
            <label>Taslak şehri<input value={proposal.brief.city} maxLength={80} onChange={e => setProposal(p => ({ ...p, brief: { ...p.brief, city: e.target.value } }))} /></label>
            <label>Taslak kişi sayısı<input type="number" min="2" max={maxParticipants} value={proposal.brief.group_size ?? ''} onChange={e => setProposal(p => ({ ...p, brief: { ...p.brief, group_size: e.target.value ? Number(e.target.value) : null } }))} /></label>
          </div>
          <ConditionsEditor prefix="Taslak " value={proposal.brief.conditions} onChange={conditions => setProposal(p => ({ ...p, brief: { ...p.brief, conditions } }))} />
          {proposal.questions?.map(q => <StatusNotice key={q}>{q}</StatusNotice>)}
          {carriedSettings(proposal.brief).map(line => <p key={line}>{line}</p>)}
          {proposal.brief.indoor_backup && <p>Kapalı alan için B planı isteniyor.</p>}
          {proposal.warnings.filter(w => !w.startsWith('Erişilebilirlik:')).map(w => <p key={w} className="hint">{w}</p>)}
          <div className="action-row"><button type="button" className="secondary" disabled={disabled || Boolean(proposal.questions?.length)} onClick={() => {
            version.current += 1; setBrief(proposal.brief); setContextMode('continue')
            if (proposal.selected_plan_id) { setSelected(proposal.selected_plan_id); go({ step: 'plans' }) }
            else { setResult(null); setSelected(null); onFocus('plan-wish') }
            setProposal(null)
          }}><Check size={16} aria-hidden="true" /> Taslağı kullan</button>
            <button type="button" className="secondary" disabled={disabled} onClick={() => { setProposal(null); onFocus('plan-wish') }}><X size={16} aria-hidden="true" /> Vazgeç</button></div>
        </div>}
      </Fold>
      <div className="field-grid">
        <label>Plan şehri{askCity && <span className="field-problem" id="plan-city-problem">{askCity}</span>}<input id="plan-city" value={brief.city} maxLength={80} disabled={disabled} {...asked('Plan şehri', askCity, 'plan-city-problem')} onChange={e => update('city', e.target.value)} /></label>
        <label>İlçe veya semt (isteğe bağlı)<input value={brief.area} maxLength={100} disabled={disabled} onChange={e => update('area', e.target.value)} /></label>
        <label>Kaç kişisiniz?{askCount && <span className="field-problem" id="plan-count-problem">{askCount}</span>}<input id="plan-count" type="number" min={2} max={maxParticipants} value={brief.group_size ?? ''} disabled={disabled} {...asked('Kaç kişisiniz?', askCount, 'plan-count-problem')} onChange={e => update('group_size', e.target.value === '' ? null : Number(e.target.value))} /></label>
        <label>Birlikte geçireceğiniz süre<select value={brief.duration_minutes} disabled={disabled} onChange={e => update('duration_minutes', Number(e.target.value))}>
          {[...new Set([30, 45, 60, 90, 120, 180, 240, 360, brief.duration_minutes])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n} dakika</option>)}</select></label>
        {Object.entries(planOptions).map(([key, options]) => <label key={key}>{optionNames[key]}<select value={brief[key]} disabled={disabled} onChange={e => update(key, e.target.value)}>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>)}
      </div>
      <fieldset disabled={disabled}><legend>İlgi alanları</legend>
        <div className="chips">{planInterests.map(([id, label]) => <label className="chip" key={id}><input type="checkbox" checked={brief.interests.includes(id)} onChange={() => update('interests', brief.interests.includes(id) ? brief.interests.filter(i => i !== id) : [...brief.interests, id])} />{label}</label>)}</div></fieldset>
      {carriedSettings(brief).length > 0 && <div className="plan-carried"><strong>Anlattıklarınızdan</strong>
        <ul>{carriedSettings(brief).map(line => <li key={line}>{line}</li>)}</ul>
        <button type="button" className="secondary" disabled={disabled} onClick={clearCarried}><X size={16} aria-hidden="true" /> Bunları kaldır</button></div>}
      <label className="check-line"><input type="checkbox" checked={!!brief.indoor_backup} disabled={disabled} onChange={e => update('indoor_backup', e.target.checked)} />Yağmur ihtimaline karşı kapalı alanda B planı ekle</label>
      <ConditionsSummary value={brief.conditions} />
      <Fold title="Kesin koşullar ve TL bütçesi"><ConditionsEditor value={brief.conditions} onChange={value => update('conditions', value)} disabled={disabled} /></Fold>
      <p className="hint">Planınız yalnızca bu oturumda tutulur ve iki saat işlem yapılmadığında temizlenir.</p>
    </Step>

    <Step id="plans" current={step} title="Plan fikirleri">
      {!result?.plans.length && <div className="empty-results"><Sparkles size={30} aria-hidden="true" /><strong>Bugün neye zaman ayıralım?</strong><p>Sohbet, kültür, doğa veya birlikte bir şeyler üretmek. Bilgileri girip “Plan öner”e basın.</p></div>}
      {result?.plans.length > 0 && <div className="plan-list">{result.plans.map(plan => <article className="card plan-card" key={plan.id}>
        <div className="plan-meta"><span><Clock3 size={16} aria-hidden="true" />{plan.duration_minutes} dk</span><span><Users size={16} aria-hidden="true" />{plan.handoff.group_size} kişi</span><span><MapPin size={16} aria-hidden="true" />{plan.handoff.city}</span></div>
        <h3>{plan.title}</h3><p>{plan.summary}</p><p className="hint">{plan.reason}</p>
        <div id={`plan-${plan.id}`} hidden={selected !== plan.id}>
          <ol className="plan-steps">{plan.steps.map(part => <li key={part.title}><span>{part.title}</span><strong>{part.minutes} dk</strong></li>)}</ol>
          {plan.checks.map(check => <p className="hint" key={check}>{check}</p>)}
        </div>
        <div className="action-row">
          <button type="button" className="secondary" disabled={disabled} onClick={() => review(plan)}><ArrowRight size={16} aria-hidden="true" /> Ortayol’da mekân bul</button>
          <button type="button" className="text-button" aria-expanded={selected === plan.id} aria-controls={`plan-${plan.id}`} onClick={() => setSelected(selected === plan.id ? null : plan.id)}>{selected === plan.id ? 'Planı daralt' : 'Planı incele'}</button>
        </div>
        {brief.indoor_backup && (result.backups?.[plan.id] ? <div className="plan-backup"><strong>B planı: {result.backups[plan.id].title}</strong>
          <p>{result.backups[plan.id].summary}</p><p className="hint">{plan.duration_minutes} dk, {plan.handoff.group_size} kişi. Bütçe koşulları korunur; fiyat ve müsaitlik doğrulanmamıştır.</p>
          <button type="button" className="secondary" disabled={disabled} onClick={() => review(result.backups[plan.id])}>B planı için mekân bul</button></div>
          : <p className="hint">Koşullarınızı koruyan kapalı alan alternatifi bulunamadı.</p>)}
      </article>)}</div>}
      {result?.warnings.map(w => <p key={w} className="hint">{w}</p>)}
    </Step>

    <Sheet open={sheet === 'transfer' && Boolean(pending)} onClose={() => { if (!transferring) onClose() }} title="Mekân aramasına aktar" className="short"
      footer={<><button type="button" className="secondary" disabled={transferring} onClick={onClose}>Planda kal</button>
        <button type="button" className="primary" disabled={transferring} onClick={transfer}><ArrowRight size={16} aria-hidden="true" /> {transferring ? 'Aktarılıyor…' : 'Bilgileri aktar'}</button></>}>
      {pending && <><p><strong>{pending.title}</strong>, {pending.handoff.city}, {pending.handoff.group_size} kişi</p>
        <p>Şehir, kişi sayısı, mekân türü, kriter ağırlıkları ve kesin koşullar aktarılacak. Eski arama sonuçları ve konumlar temizlenecek; planınız burada kalacak.</p>
        <ConditionsSummary value={pending.handoff.conditions} />
        {carriedSettings(pending.handoff).map(line => <p key={line}>{line}</p>)}
        <p>Puan %{pending.handoff.criterion_weights.rating}, Fiyat %{pending.handoff.criterion_weights.cost}, Yakınlık %{pending.handoff.criterion_weights.proximity}</p>
        <p className="hint">Planda geçmeyen saat aralığı, adalet, karbon ve erişim ayarlarınız olduğu gibi kalır.</p>
        <p className="hint">Konumları “Mekân bul” bölümünde girersiniz; açık bir odanız varsa üyelerin yerleri korunur. Henüz arama yapılmayacak.</p></>}
    </Sheet>
    {active && bar && (message || suggest) && createPortal(<ActionBar message={message}>{suggest}</ActionBar>, bar)}
  </section>
}
