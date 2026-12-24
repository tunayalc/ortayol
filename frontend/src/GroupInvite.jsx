import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Accessibility, CheckCircle2, Copy, Navigation, RefreshCw, Save, Share2, Trash2, UserMinus, UserPlus, Users } from 'lucide-react'
import { api, supports } from './api'
import { PlacePicker, WeightSelect } from './LocationTools'
import { travelModes } from './planner'
import { CalendarButton, Fold, StatusNotice } from './ui'
import { atTime, forgetRoom, forgetSeat, hoursText, httpsLink, openedRoom, rememberOpened, rememberRoom, rememberSeat, renameSavedRoom, roomChanges, roomLink, sameChoice, savedRooms, seatFor, tripText } from './rooms'

const HOST_POLL_MS = 5000, GUEST_POLL_MS = 20000
const modeName = value => travelModes.find(m => m.value === value)?.label || ''
const defaultName = value => modeName(value) ? `Varsayılan (${modeName(value)})` : 'Varsayılan'

/** The share menu of the device, or the clipboard where there is none. True when something was copied. */
async function shareOrCopy(data, text) {
  if (navigator.share) try { await navigator.share(data); return false } catch (e) { if (e?.name === 'AbortError') return false }
  await navigator.clipboard.writeText(text)
  return true
}

/** What came of the press stands on the button itself for a moment; a note elsewhere could be off the screen. */
function SendButton({ icon: Icon, label, copied, className = 'secondary', send }) {
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''), 4000)
    return () => clearTimeout(timer)
  }, [result])
  return <><button type="button" className={className} onClick={() => void send().then(done => setResult(done ? 'Kopyalandı' : ''), () => setResult('Kopyalanamadı'))}>
    <Icon size={16} aria-hidden="true" /> {result || label}</button>
    <span className="sr-only" role="status">{result && (result === 'Kopyalandı' ? copied : 'Kopyalanamadı; metni seçip kopyalayın.')}</span></>
}

function Sources({ choices }) {
  const names = [...new Set([...(choices.some(c => c.provider === 'google') ? ['Google Maps'] : []), ...choices.flatMap(c => c.attributions || []).map(a => a.provider)].filter(Boolean))]
  return names.length > 0 && <small>{names.join(' · ')}</small>
}

/** One place on the vote or in the decision: what, when, where and, for a member, only their own trip. */
function Choice({ choice, trip, stepFree, votes, more, className = 'choice', children }) {
  const link = httpsLink(choice.directions_url)
  return <article className={className} aria-label={choice.name}>
    <div className="choice-head"><h3>{choice.name}</h3>{votes >= 0 && <strong className="choice-votes">{votes} oy</strong>}</div>
    {choice.meeting_time && <p className="choice-time">{choice.meeting_time}</p>}
    {choice.address && <p>{choice.address}</p>}
    {hoursText(choice.opening_hours) && <p>{hoursText(choice.opening_hours)}.</p>}
    {tripText(trip) && <p>{tripText(trip)}.</p>}
    {stepFree && choice.accessible_verified === false && <p className="choice-warning"><Accessibility size={16} aria-hidden="true" /> Basamaksız girişi doğrulanmamış; mekânı arayıp sorun.</p>}
    <div className="choice-actions">{children}
      {link && <a className="secondary" href={link} target="_blank" rel="noopener noreferrer" aria-label={`${choice.name} için yol tarifi`}><Navigation size={16} aria-hidden="true" /> Yol tarifi</a>}{more}
    </div>
  </article>
}

function Decision({ choice, trip, stepFree, children }) {
  return <section className="decision" id="group-decision" tabIndex={-1} aria-label="Grubun kararı">
    <span className="decision-label"><CheckCircle2 size={16} aria-hidden="true" /> Karar verildi</span>
    <Choice choice={choice} trip={trip} stepFree={stepFree} className="decision-place" more={<CalendarButton place={choice} />}>{children}</Choice>
    <Sources choices={[choice]} />
  </section>
}

/** The host's side of the vote: open it, announce the decision, change it or take it back.
 * A choice that is among the results on the screen has its votes on that card; only the others are listed here. */
function HostVote({ room, result, current, run, showVote, onSearch }) {
  const [refused, setRefused] = useState(null)  // the results the server no longer accepts, and why
  const outdated = Boolean(result) && refused?.result === result
  const decided = room.choices.find(c => c.id === room.decision)
  const results = result?.recommendations || [], found = current && !outdated ? results.slice(0, 3) : []
  const apart = room.choices.filter(c => !results.some(item => sameChoice(c, item)))
  const canDecide = supports('group_decision_v1')
  const act = (fn, gone) => run(async () => {
    setRefused(null)
    try { showVote(await fn(), gone) } catch (e) {
      if (!result || !/Yeniden arayın/.test(e.message) || ![404, 409].includes(e.status)) throw e
      // 409: made for other starting points; 404: the search itself is gone from the server.
      setRefused({ result, text: e.status === 404 ? e.message : 'Bu sonuçlar grubun güncel başlangıç noktalarına veya ulaşım seçimlerine ait değil.' })
    }
  })
  const vote = ids => act(() => api.groupBallot(result.scenario.id, ids))
  /** Announces a result that is on the screen, with its time, also in place of an earlier decision. */
  const announce = item => act(() => api.decide(item.candidate.id, result.scenario.id))
  const cancelVote = () => { if (confirm('Oylama iptal edilsin mi? Verilen oylar silinir; oda ve kişiler kalır.')) act(() => api.decide(null), 'Oylama iptal edildi.') }
  function share() {
    const link = httpsLink(decided.directions_url)
    const text = [`${room.name}: ${decided.name}`, decided.meeting_time, decided.address, link && `Yol tarifi: ${link}`].filter(Boolean).join('\n')
    return shareOrCopy({ title: `Ortayol - ${room.name}`, text }, text)
  }
  const votes = apart.length > 0 && <>{apart.map(c => <Choice key={c.id} choice={c} stepFree={room.step_free} votes={c.votes}>
    {canDecide && !decided && <button type="button" className="secondary" aria-label={`Kararı açıkla: ${c.name}`} onClick={() => act(() => api.decide(c.id))}>Kararı açıkla</button>}
  </Choice>)}<Sources choices={apart} /></>

  const refusal = outdated && <div className="room-outdated" role="alert"><p>{refused.text}</p>
    <button type="button" className="secondary" onClick={onSearch}>Güncel bilgilerle yeniden ara</button></div>
  if (decided) return <div className="room-vote">
    <Decision choice={decided} stepFree={room.step_free}>
      <SendButton icon={Share2} label="Kararı paylaş" copied="Karar kopyalandı." className="primary" send={share} />
    </Decision>
    <div className="field-row"><small>Üyeler, odaya sonradan katılanlar da, kararı kendi sayfalarında görür. Siz değiştirene veya geri alana kadar geçerlidir.</small>
      <button type="button" className="text-button" onClick={() => act(() => api.decide(null), 'Karar geri alındı.')}>Kararı geri al</button></div>
    {refusal}
    {found.some(item => !room.choices.some(c => sameChoice(c, item))) && <Fold title="Yeni sonuçlardan birini seç">
      <p>Seçtiğiniz yer önceki kararın yerine geçer. Yeniden oylamak için önce kararı geri alın.</p>
      {found.filter(item => !sameChoice(decided, item)).map(item => <button type="button" className="secondary" key={item.candidate.id} aria-label={`Kararı değiştir: ${item.candidate.name}`}
        onClick={() => announce(item)}>{[item.candidate.name, item.meeting_time].filter(Boolean).join(' · ')}</button>)}</Fold>}
    {room.choices.length > 1 && votes && <Fold title="Oylama sonucu">{votes}</Fold>}
  </div>
  if (room.choices.length) return <div className="room-vote">
    <div className="field-row"><h3 id="vote-heading" tabIndex={-1}>Grup oyları</h3>
      {canDecide && <button type="button" className="text-button" onClick={cancelVote}>Oylamayı iptal et</button>}</div>
    {refusal}
    <p className="hint">Oylar Ortayol sıralamasını değiştirmez.{canDecide && ' Hazır olduğunuzda kararı siz açıklarsınız.'} Yeni bir arama da oylamayı sıfırlar; oda ve kişiler kalır.</p>
    {found.some(item => room.choices.some(c => c.id === item.candidate.id && !sameChoice(c, item))) && <>
      <p>Sonuçlardaki saatler oylamadakinden farklı.</p>
      <button type="button" className="secondary" onClick={() => vote(room.choices.map(c => c.id))}>Oylamadaki saatleri güncelle</button></>}
    {votes}</div>
  if (found.length >= 2) return <button type="button" className="secondary" onClick={() => vote(found.map(x => x.candidate.id))}>Sonuçları odada oylamaya aç</button>
  if (found.length === 1 && canDecide) return <button type="button" className="secondary" onClick={() => announce(found[0])}>Kararı açıkla: {found[0].candidate.name}</button>
  return refusal || null
}

function ShareLink({ link, name }) {
  const text = `${name} odasına katıl, başlangıç noktanı ekle: ${link}`, copied = 'Bağlantı kopyalandı.'
  return <div className="room-share">
    <label>Oda bağlantısı<input aria-label="Oda bağlantısı" readOnly value={link} onFocus={e => e.target.select()} /></label>
    <div className="room-share-actions">
      <SendButton icon={Share2} label="Paylaş" copied={copied} className="primary" send={() => shareOrCopy({ title: `Ortayol - ${name}`, text, url: link }, link)} />
      <a className="secondary" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
      <a className="secondary" href={`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`${name} odasına katıl`)}`} target="_blank" rel="noopener noreferrer">Telegram</a>
      <SendButton icon={Copy} label="Kopyala" copied={copied} send={() => navigator.clipboard.writeText(link).then(() => true)} />
    </div>
  </div>
}

/** Starting point the host enters for a person they added. Never the device location: it is not that person's. */
function ManagedPlace({ seat, index, disabled, onPlace }) {
  const [text, setText] = useState('')
  if (seat.ready) return <div className="room-member-place">
    <button type="button" className="secondary" disabled={disabled} onClick={() => onPlace(index, null, seat.travel_mode)}>{seat.name} için konumu değiştir</button>
  </div>
  return <div className="room-member-place">
    <PlacePicker label={`${seat.name} nereden gelecek?`} value={text} disabled={disabled} allowLocate={false}
      onChange={setText} onPick={item => onPlace(index, { lat: item.lat, lng: item.lng }, seat.travel_mode)} />
  </div>
}

function AddMember({ disabled, defaultMode, onAdd }) {
  const [name, setName] = useState(''), [mode, setMode] = useState('')
  return <Fold title="Bağlantıyı açmayacak birini ekleyin">
    <label>Adı<input placeholder="Kişinin adı" value={name} maxLength={40} disabled={disabled} onChange={e => setName(e.target.value)} /></label>
    <label>Ulaşım<select value={mode} disabled={disabled} onChange={e => setMode(e.target.value)}>
      <option value="">Varsayılan</option>{travelModes.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
    </select></label>
    <button type="button" className="secondary" disabled={disabled || !name.trim()} onClick={async () => { if (await onAdd(name.trim(), mode)) setName('') }}><UserPlus size={16} /> Kişi ekle</button>
    <small>Bu kişinin konumunu siz girersiniz. Kayıtlı odada yalnızca adı kalır, konumu her buluşmada yeniden girilir.</small>
  </Fold>
}

/** Host side of a room: create or reopen, share one link. Members add their own name and starting point;
 * the host only sets each member's weight. The host can also add people by name and enter their points.
 * Ready members are synced into the search automatically, unless results are on the screen: then the
 * host is told what changed and decides.
 *
 * onRoom(room): the open room, null when there is none, undefined while that is not known. Its `decide` announces
 * a choice, because the votes stand on the cards of the results. The button that creates a room is in the action bar.
 *
 * onSync(points | null, { stepFree }): the search list for this room; null when no room is open,
 * undefined when only the need for step-free access changed and the list stays.
 * onSearch(): search again with the list that was just handed over.
 * The vote and the decision belong to the results, so they are drawn in voteSpot, an element of that step;
 * besideResults tells that this step is the one on the screen, onShowDecision opens it; the way to a running vote is in the action bar.
 * onFocus(id) moves the focus when the pressed button goes away. `transport` and `access` are settings of the search
 * that belong beside the members. */
export function RoomHost({ result, scenarioId = '', people, defaultMode = '', onRoom, onSync, onWeight, onSearch, onFocus, disabled, voteSpot, besideResults, onShowDecision, transport, access }) {
  const [room, setRoom] = useState(null), [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState('')
  const [rooms, setRooms] = useState(savedRooms), [name, setName] = useState(''), [saveName, setSaveName] = useState('')
  const [synced, setSynced] = useState(''), [change, setChange] = useState(null), [retry, setRetry] = useState(0)
  const [syncError, setSyncError] = useState(''), [offline, setOffline] = useState(false)
  const busyRef = useRef(false), edits = useRef(0), statusLine = useRef(null)
  // One action at a time. Its button stays enabled meanwhile, because a disabled one would lose the focus.
  async function run(fn) {
    if (busyRef.current) return false
    busyRef.current = true; edits.current += 1; setNotice('')
    try { await fn(); return true } catch (e) { setNotice(e.message); return false } finally { busyRef.current = false }
  }
  const load = () => run(async () => { const mine = await api.group(); setRoom(mine?.room ? mine : null); setSaveName(mine?.name || ''); setLoaded(true) })
  function enter(next, key) {
    rememberOpened(key); setRoom(next); setSaveName(next.name); onFocus('room-heading')
  }
  const create = () => run(async () => enter(await api.createRoom(name.trim() || 'Oda'), ''))
  /** Every change of the vote ends where its outcome stands. */
  function showVote(next, gone = '') {
    setRoom(next)
    if (!next.choices.length) setNotice(gone)
    onFocus(next.decision ? 'group-decision' : next.choices.length ? 'vote-heading' : 'room-status')
  }
  useEffect(() => { void load() }, [])

  async function refresh() {
    if (document.visibilityState !== 'visible' || busyRef.current) return
    const asked = edits.current
    try {
      const next = await api.group()
      if (asked !== edits.current) return  // the host did something meanwhile; this answer is older
      setOffline(false)
      if (next?.room) { setRoom(next); return }
      setRoom(null); setNotice('Odanın süresi doldu. Kayıtlı bir odayı yeniden açabilir veya yeni oda kurabilirsiniz.')
    } catch { if (asked === edits.current) setOffline(true) }
  }
  useEffect(() => {
    if (!room) return
    const timer = setInterval(refresh, HOST_POLL_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [Boolean(room)])
  useEffect(() => {
    onRoom(!loaded ? undefined : room && { ...room, decide: supports('group_decision_v1') ? id => run(async () => showVote(await api.decide(id))) : null })
  }, [loaded, room])
  // What the room answers must be seen, also when the button was further down.
  useEffect(() => { if (notice) statusLine.current?.scrollIntoView({ block: 'nearest' }) }, [notice])
  useEffect(() => { if (room) setNotice('') }, [besideResults])
  // Replacing or deleting the search ends its vote on the server.
  useEffect(() => { if (room) void refresh() }, [scenarioId])

  // Read each time: another tab may have opened a different room, perhaps with the same name.
  const openedKey = openedRoom()
  const local = room?.saved ? savedRooms().find(r => r.key === openedKey && r.name === room.name) : null
  const join = room?.join || local?.join
  const readySeats = room?.seats.filter(s => s.ready) || []
  const ready = readySeats.length
  const names = JSON.stringify(ready >= 2 ? readySeats.map((s, i) => s.name || `Kişi ${i + 1}`) : [])
  const labels = JSON.stringify((people || []).map(p => p.label))
  const signature = room ? JSON.stringify([room.revision ?? 0, Boolean(room.step_free), readySeats.map(s => [s.name, s.travel_mode || ''])]) : ''
  const stale = Boolean(room) && (signature !== synced || labels !== names)

  function apply(points, from) {
    setSynced(from); setChange(null)
    onSync(points, { stepFree: Boolean(room.step_free) })
  }
  // Keep the search list in step with the room, but never swap locations under existing results.
  useEffect(() => {
    if (!stale || disabled) return
    let current = true, timer
    const read = ready >= 2 ? api.groupLocations() : Promise.resolve([])
    read.then(points => {
      if (!current) return
      setSyncError('')
      if (!result) { apply(points, signature); return }
      const lines = ready >= 2 ? roomChanges(people, points) : ['Odada konumunu ekleyen en az iki kişi kalmadı.']
      if (room.step_free && !result.scenario?.accessible) lines.push('Grupta basamaksız erişim ihtiyacı bildirildi.')
      if (!lines.length && labels !== names) lines.push('Odadaki kişi listesi değişti.')
      if (lines.length) setChange({ points, lines, signature })
      else { setSynced(signature); setChange(null); onSync(undefined, { stepFree: Boolean(room.step_free) }) }
    }, error => {
      if (!current) return
      setSyncError(error.message)
      timer = setTimeout(() => setRetry(n => n + 1), HOST_POLL_MS)
    })
    return () => { current = false; clearTimeout(timer) }
  }, [signature, names, labels, stale, disabled, Boolean(result), retry])
  useEffect(() => { if (loaded && !room) { setSynced(''); setChange(null); setSyncError(''); onSync(null, { stepFree: false }) } }, [loaded, Boolean(room)])

  const status = <p ref={statusLine} id="room-status" role="status" tabIndex={-1}>{notice || (offline ? 'Oda bilgisi şu anda güncellenemiyor; kendiliğinden yeniden denenecek.' : '')}</p>
  if (!loaded) return <section className="room-panel">{!notice ? <p>Oda bilgisi yükleniyor…</p>
    : <button type="button" className="secondary" onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> Yeniden dene</button>}{status}</section>
  if (!room) return <section className="room-panel">
    <form id="new-room" className="group-actions" onSubmit={e => { e.preventDefault(); void create() }}>
      <label>Oda adı<input placeholder="Örn. Cuma ekibi" value={name} maxLength={40} disabled={disabled} onChange={e => setName(e.target.value)} /></label>
      {status}
      {rooms.length > 0 && <div className="saved-rooms"><h3>Kayıtlı odalarım</h3>
        {rooms.map(r => <div className="saved-room" key={r.key}><strong>{r.name}</strong>
          <button type="button" className="secondary" disabled={disabled} onClick={() => run(async () => { const opened = await api.openRoom(r.key); renameSavedRoom(r.key, opened.name); setRooms(savedRooms()); enter(opened, r.key) })}>Aç</button>
          <button type="button" className="icon-button" title="Kaydı sil" aria-label={`${r.name} kaydını sil`} disabled={disabled} onClick={() => run(async () => {
            if (!confirm(`"${r.name}" odasının kaydı ve üye adları silinsin mi? Bu geri alınamaz.`)) return
            try { await api.forgetRoom(r.key) } catch (e) { if (e.status !== 404) throw e }
            forgetRoom(r.key); setRooms(savedRooms()); setNotice('Oda kaydı silindi.'); onFocus('room-status')
          })}><Trash2 size={18} aria-hidden="true" /></button></div>)}
      </div>}
    </form></section>

  // What changed in the room matters in both places, so it stands in whichever of them is on the screen.
  const news = <>
    {result && stale && change && <div className="room-outdated" role="status">{change.lines.map((line, i) => <p key={i}>{line}</p>)}
      <p>Ekrandaki sonuçlar önceki bilgilere göre. Güncelleyip yeniden arayın; bu sonuçlar temizlenir.</p>
      <button type="button" className="secondary" onClick={() => { apply(change.points, change.signature); setNotice('Konumlar güncellendi. Şimdi "Buluşma yerini bul" ile yeniden arayın.'); onFocus('room-status') }}>Konumları güncelle</button></div>}
    {syncError && stale && <div className="room-outdated" role="status"><p>Kişilerin konumları alınamadı: {syncError}</p>
      <button type="button" className="secondary" onClick={() => setRetry(n => n + 1)}>Şimdi yeniden dene</button></div>}
  </>
  const decision = room.choices.find(c => c.id === room.decision)
  let readyIndex = -1
  return <section className="room-panel">
    {voteSpot && createPortal(<fieldset className="group-actions" disabled={disabled}>
      {besideResults && news}
      <HostVote room={room} result={result} current={!stale} run={run} showVote={showVote}
        onSearch={() => run(async () => { apply(await api.groupLocations(), signature); onSearch() })} />
      {besideResults && status}
    </fieldset>, voteSpot)}
    <div className="room-head"><Users size={18} aria-hidden="true" /><h3 id="room-heading" tabIndex={-1}>{room.name}</h3>{room.saved && <span className="room-badge">Kayıtlı</span>}</div>
    {decision ? <StatusNotice kind="success">Karar verildi: {decision.name}
      <button type="button" className="secondary" onClick={onShowDecision}>Kararı gör</button></StatusNotice>
      : room.choices.length > 0 && <StatusNotice>Odada oylama sürüyor.</StatusNotice>}
    {!besideResults && <fieldset className="group-actions room-news" disabled={disabled}>{news}</fieldset>}
    <div className="stack">
      {join ? <ShareLink link={roomLink(join)} name={room.name} /> : <p className="error">Bu odanın bağlantısı bu cihazda yok.</p>}
      {!besideResults && status}
      <p className="hint">Üyeler birbirinin konumunu görmez.{!room.saved && ' Bağlantı, oda açıkken ve son kullanımdan iki saat sonrasına kadar çalışır. Daha sonra katılacaklar varsa odayı kaydedin.'}</p>
      {transport}
    </div>
    <fieldset className="group-actions" disabled={disabled}>
      <div className="room-members" aria-live="polite">
        <h3 id="members-heading" tabIndex={-1}>Katılanlar ({room.seats.length}/{room.capacity}) · Konum ekleyen: {ready}</h3>
        {room.step_free && <p className="room-need"><Accessibility size={16} aria-hidden="true" /> Grupta basamaksız erişim ihtiyacı var.</p>}
        {!room.seats.length && <p>Henüz kimse katılmadı. Bağlantıyı paylaşın.</p>}
        {room.seats.map((s, i) => {
          if (s.ready) readyIndex += 1
          const person = s.ready && people?.[readyIndex]?.label === s.name ? people[readyIndex] : null
          const index = readyIndex
          return <div key={s.id || i} id={`member-${i + 1}`} tabIndex={-1}><div className="room-member">
            <div><strong>{s.name}</strong>{s.managed && <span className="room-badge">Siz eklediniz</span>}
              <span className={s.ready ? 'pass' : ''}>{s.ready ? 'Konum eklendi' : s.managed ? 'Konumunu siz girin' : 'Konum bekleniyor'}{s.travel_mode ? ` · ${modeName(s.travel_mode)}` : s.ready ? ` · ${defaultName(defaultMode)}` : ''}</span></div>
            {person && <WeightSelect name={s.name} value={person.delta_weight} onChange={value => onWeight(index, value)} />}
            {(!room.choices.length || room.decision) && <button type="button" className="icon-button" aria-label={`${s.name} kişisini odadan çıkar`}
              onClick={() => run(async () => { setRoom(await api.removeMember(i + 1, s.id)); onFocus('members-heading') })}><UserMinus size={18} aria-hidden="true" /></button>}
          </div>
          {s.managed && !room.choices.length && !result && <ManagedPlace seat={s} index={i + 1} disabled={disabled}
            onPlace={(seat, location, mode) => run(async () => { setRoom(await api.placeMember(seat, s.id, location, mode)); onFocus(`member-${seat}`) })} />}
          </div>
        })}
        {room.seats.length > 0 && <p className="hint">Ağırlığı yüksek kişiye yakın yerler öne çıkar.</p>}
      </div>
      {/* The host takes a seat the way everybody does: on the page behind the link. */}
      {join && !seatFor(join) && room.seats.length < room.capacity && <a className="secondary" href={roomLink(join)} target="_blank" rel="noopener noreferrer"><UserPlus size={16} aria-hidden="true" /> Kendi yerimi ekle</a>}
      {access}
      <div>
        {!room.choices.length && room.seats.length < room.capacity && <AddMember disabled={disabled} defaultMode={defaultMode}
          onAdd={(name, mode) => run(async () => { const next = await api.addMember(name, mode); setRoom(next); onFocus(`member-${next.seats.length}`) })} />}
        <Fold title="Oda ayarları">
          {!room.saved ? <>
            <label>Sık buluşuyorsanız odayı kaydedin<input placeholder="Oda adı" value={saveName} maxLength={40} onChange={e => setSaveName(e.target.value)} /></label>
            <button type="button" className="secondary" disabled={!saveName.trim()} onClick={() => run(async () => {
              const saved = await api.saveRoom(saveName.trim())
              rememberRoom({ name: saved.name, key: saved.owner_key, join: saved.join || join })
              setRooms(savedRooms()); rememberOpened(saved.owner_key); setRoom(saved)
              setNotice('Oda kaydedildi. Aynı bağlantı sonraki buluşmalarda da çalışır; konumlar her seferinde yeniden eklenir.'); onFocus('room-status')
            })}><Save size={16} aria-hidden="true" /> Odayı kaydet</button>
            <small>Kayıtta oda adı ile üyelerin (sizin eklediğiniz kişiler dahil) adları ve ulaşım tercihleri tutulur; konumlar tutulmaz. 90 gün kullanılmazsa silinir.</small>
          </> : <>
            <label>Oda adı<input value={saveName} maxLength={40} onChange={e => setSaveName(e.target.value)} /></label>
            <button type="button" className="secondary" disabled={!saveName.trim() || saveName.trim() === room.name} onClick={() => run(async () => {
              const renamed = await api.renameRoom(saveName.trim()); setRoom(renamed); onFocus('room-heading')
              if (openedKey) { renameSavedRoom(openedKey, renamed.name); setRooms(savedRooms()) }
            })}>Adı değiştir</button>
          </>}
          <button type="button" className="secondary" onClick={() => run(async () => {
            await api.closeGroup(); setRoom(null); rememberOpened('')
            setNotice(room.saved ? 'Buluşma bitti; oda kayıtlı kalıyor.' : 'Oda kapatıldı.'); onFocus('room-status')
          })}>{room.saved ? 'Bu buluşmayı bitir' : 'Odayı kapat'}</button>
        </Fold>
      </div>
    </fieldset></section>
}

/** The draft lives in GuestBody, so news from the room never wipes what somebody is typing. */
function GuestLocation({ view, draft, setDraft, onSave, onCancel }) {
  const set = patch => setDraft(current => ({ ...current, ...patch }))
  const { text, point, mode, stepFree } = draft
  return <>
    <PlacePicker label="Başlangıç noktanız" value={text} place={point?.label}
      onChange={value => set({ text: value, point: null })}
      onPick={item => set({ text: item.name, point: { lat: item.lat, lng: item.lng, label: item.address || item.name } })} />
    {view.room && <label>Nasıl geleceksiniz?
      <select value={mode} onChange={e => set({ mode: e.target.value })}><option value="">Oda sahibinin seçimi</option>
        {travelModes.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}</select></label>}
    {typeof view.step_free === 'boolean' && <label className="check-line">
      <input type="checkbox" checked={stepFree} onChange={e => set({ stepFree: e.target.checked })} />
      <span><strong>Basamaksız erişime ihtiyacım var</strong><small>Oda sahibine yalnızca grupta böyle bir ihtiyaç olduğu gösterilir; adınız yazılmaz, ama kim olduğunu tahmin edebilir.</small></span>
    </label>}
    <button type="button" className="primary" disabled={!point} onClick={() => onSave({ location: { lat: point.lat, lng: point.lng },
      ...(view.room ? { travel_mode: mode || null } : {}), ...(typeof view.step_free === 'boolean' ? { step_free: stepFree } : {}) })}>Başlangıç noktamı kaydet</button>
    {onCancel && <button type="button" className="secondary" onClick={onCancel}>Vazgeç</button>}
    {!point && <small>Yer adını yazıp büyütece (Ara) basın ve listeden seçin, ya da konum simgesiyle (Konumum) bulunduğunuz yeri kullanın.</small>}
  </>
}

function GuestVote({ view, act }) {
  const joined = view.ready || view.choices.some(c => c.my_trip)  // a point is deleted after two hours, the right to vote is not
  return <div className="room-vote"><h2>Nerede buluşalım?</h2>
    <p>{joined ? 'Size uyan yere oy verin; oyunuzu değiştirebilirsiniz.' : 'Oylama başladığında başlangıç noktanız ekli değildi; bu oylamada oy kullanamazsınız.'}</p>
    {view.choices.map(c => <Choice key={c.id} choice={c} trip={c.my_trip} stepFree={view.step_free} votes={c.votes}>
      {joined && <button type="button" aria-pressed={view.vote === c.id} className={view.vote === c.id ? 'primary' : 'secondary'} aria-label={`${c.name} için oy ver`}
        onClick={() => act('vote', { candidate_id: c.id })}>{view.vote === c.id ? 'Oyunuz bu' : 'Oy ver'}</button>}
    </Choice>)}
    <Sources choices={view.choices} /></div>
}

const deletedAt = seconds => new Date(Date.now() + seconds * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })

/** `arrived`: this person has just joined. Their part takes the focus then, and whenever its pressed button makes room for something else. */
function GuestBody({ view, act, arrived = false, extra }) {
  const [editing, setEditing] = useState(false)
  const own = useRef(null), [turns, setTurns] = useState(arrived ? 1 : 0)
  useEffect(() => { if (turns) own.current?.focus() }, [turns])
  const edit = on => { setEditing(on); setTurns(n => n + 1) }
  const [draft, setDraft] = useState({ text: '', point: null, mode: view.travel_mode || '', stepFree: Boolean(view.step_free) })
  const decided = view.choices.find(c => c.id === view.decision)
  const voting = view.choices.length > 0
  const withdraw = async () => {
    if (voting && !decided && !confirm('Konumunuzu geri çekerseniz oylama herkes için sıfırlanır. Devam edilsin mi?')) return
    if (await act('withdraw')) { setDraft(current => ({ ...current, text: '', point: null, stepFree: false })); edit(false) }
  }
  const leave = <>
    {view.ready && <button type="button" className="secondary" onClick={withdraw}>Konumumu geri çek</button>}
    {view.ready && <small>Geri çekme, düzenleyenin daha önce aramaya aktardığı bir kopyayı silmez.</small>}
    {extra}
  </>
  return <fieldset className="group-actions">
    {view.room ? <legend>{view.room_name} · {view.name}</legend> : <legend>Kişi {view.seat}</legend>}
    <div className="guest-news" aria-live="polite">
      {decided && <Decision choice={decided} trip={decided.my_trip} stepFree={view.step_free} />}
      {voting && !decided && <GuestVote view={view} act={act} />}
    </div>
    {!voting && <div className="group-actions" ref={own} tabIndex={-1} role="group" aria-label="Başlangıç noktam">
      {view.ready && !editing ? <>
        <p className="pass">Başlangıç noktanız kaydedildi{view.travel_mode ? ` (${modeName(view.travel_mode)})` : ''}. Düzenleyen aramayı başlattığında kullanılacak.{view.step_free ? ' Basamaksız erişim ihtiyacınız iletildi.' : ''}{view.place_expires_in > 0 && ` Konumunuz saat ${atTime(deletedAt(view.place_expires_in))} silinir.`}</p>
        <button type="button" className="secondary" onClick={() => edit(true)}>Başlangıç noktamı değiştir</button>
      </> : <GuestLocation view={view} draft={draft} setDraft={setDraft} onCancel={editing ? () => edit(false) : null}
        onSave={async body => { if (await act('locate', body)) edit(false) }} />}
    </div>}
    {decided && view.choices.length > 1 && <Fold title="Oylama sonucu"><ul className="vote-result">{view.choices.map(c => <li key={c.id}>{c.name}: <strong>{c.votes} oy</strong>{view.vote === c.id ? ' (oyunuz)' : ''}</li>)}</ul></Fold>}
    <button type="button" className="secondary" onClick={() => act('view')}>Durumu yenile</button>
    {voting ? <Fold title="Katılımım">{leave}</Fold> : leave}
  </fieldset>
}

function useGuest(token, onGone) {
  const [view, setView] = useState(null)
  const [notice, setNotice] = useState({ text: '' }), [connection, setConnection] = useState('')
  const [goneToken, setGoneToken] = useState(''), [attempt, setAttempt] = useState(0)
  const busyRef = useRef(false), turn = useRef(0), wasReady = useRef(false)
  const over = !token || goneToken === token
  function end(message) { wasReady.current = false; setView(null); setConnection(''); setGoneToken(token); setNotice({ text: message, error: true }); onGone?.() }

  // News arrives by itself: at once, every 20 seconds, and when the page is looked at again. It stops with the room.
  useEffect(() => {
    if (over) return
    let current = true, configured = false
    async function load(first) {
      if (busyRef.current || (first !== true && document.visibilityState !== 'visible')) return
      const asked = turn.current
      const valid = () => current && asked === turn.current  // an answer older than the last action is dropped
      try {
        if (!configured) { await api.runtimeConfig(); configured = true }
        const next = await api.guest({ token })
        if (!valid()) return
        if (wasReady.current && !next.ready && !next.choices.length) setNotice({ text: 'Başlangıç noktanız silindi; konumlar iki saat tutulur. Buluşma sürüyorsa yeniden ekleyin.' })
        wasReady.current = next.ready; setView(next); setConnection('')
      } catch (e) {
        if (!valid()) return
        if (e.status === 404) { end(e.message); return }
        if (e.status === 403) configured = false  // the session was renewed; read its key again next time
        setConnection(e.message)
      }
    }
    void load(true)
    const timer = setInterval(load, GUEST_POLL_MS)
    document.addEventListener('visibilitychange', load)
    return () => { current = false; clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [token, over, attempt])

  async function act(action, extra = {}) {
    if (busyRef.current) return null
    turn.current += 1; busyRef.current = true; setNotice({ text: '' })
    try {
      const next = await api.guest({ token, action, ...extra })
      wasReady.current = Boolean(next.ready); setView(next.left ? null : next); setConnection('')
      if (action === 'view') setNotice({ text: 'Güncel durum gösteriliyor.' })
      return next
    } catch (e) {
      if (e.status === 404) { end(e.message); return null }
      setNotice({ text: e.message, error: true })
      if (e.status === 409) await api.guest({ token }).then(setView, () => {})  // the vote opened or closed meanwhile
      return null
    } finally { busyRef.current = false }
  }
  const status = notice.text || !connection ? notice : { text: view ? 'Güncel durum alınamadı; kendiliğinden yeniden denenecek.' : connection, error: true }
  const reopen = !over && !view && connection ? () => { setConnection(''); setAttempt(n => n + 1) } : null
  return { view, setView, status, act, reopen, clear: () => setNotice({ text: '' }) }
}

const GuestStatus = ({ status, reopen }) => <>
  <p role="status" className={status.text && status.error ? 'error' : undefined}>{status.text}</p>
  {reopen && <button type="button" className="secondary" onClick={reopen}>Yeniden dene</button>}
</>
const HomeLink = () => <a href="/" target="_blank" rel="noopener">Ortayol ana sayfa</a>

/** Someone opened a room link: join with a name, then add a starting point. */
export function RoomGuest({ join }) {
  const [token, setToken] = useState(() => seatFor(join))
  const [name, setName] = useState(''), [arrived, setArrived] = useState(false), [joinNotice, setJoinNotice] = useState('')
  const joining = useRef(false)
  const guest = useGuest(token, () => { forgetSeat(join); setToken('') })
  async function enter() {
    if (joining.current) return
    joining.current = true; setJoinNotice(''); guest.clear()  // why the last seat ended is old news now
    try {
      await api.runtimeConfig()
      const joined = await api.joinRoom(join, name.trim())
      rememberSeat(join, joined.token); setArrived(true); guest.setView(joined); setToken(joined.token)
    } catch (e) { setJoinNotice(e.message) } finally { joining.current = false }
  }
  return <main className="guest-page"><span className="eyebrow">Ortayol</span><h1>Buluşma odası</h1>
    {!token && <div className="group-actions">
      <p>Grubunuz buluşma yeri arıyor. Adınızı yazıp odaya katılın, sonra başlangıç noktanızı ekleyin. Diğer üyeler konumunuzu görmez.</p>
      <label>Adınız<input value={name} maxLength={40} autoComplete="given-name" onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && name.trim()) void enter() }} /></label>
      <button type="button" className="primary" disabled={!name.trim()} onClick={() => void enter()}>Odaya katıl</button>
      <GuestStatus status={{ text: joinNotice, error: true }} />
    </div>}
    {token && !guest.view && !guest.status.text && <p>Oda açılıyor…</p>}
    {token && guest.view && <GuestBody view={guest.view} act={guest.act} arrived={arrived}
      extra={<button type="button" className="secondary" onClick={async () => {
        const resets = guest.view.ready && guest.view.choices.length > 0 && !guest.view.decision
        if (!confirm(`Odadan ayrılmak istiyor musunuz? Adınız ve konumunuz odadan silinir.${resets ? ' Oylama herkes için sıfırlanır.' : ''}`)) return
        const left = await guest.act('leave'); if (left?.left) { forgetSeat(join); setToken('') }
      }}>Odadan ayrıl</button>} />}
    <GuestStatus status={guest.status} reopen={guest.reopen} /><HomeLink /></main>
}

/** A personal invite link with one seat (#davet=...). */
export function Guest({ token }) {
  const guest = useGuest(token)
  return <main className="guest-page"><span className="eyebrow">Ortayol</span><h1>Buluşma daveti</h1>
    {!guest.view && !guest.status.text && <p>Davet açılıyor…</p>}
    {guest.view && <GuestBody view={guest.view} act={guest.act} />}
    <GuestStatus status={guest.status} reopen={guest.reopen} /><HomeLink /></main>
}
