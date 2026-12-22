import { CalendarClock, CheckCircle2, ExternalLink, Info, Route } from 'lucide-react'
import { GuideArt } from './HowTo'
import { costSourceLabel, decisionModeLabel, focusModeLabel, focusSourceLabel, kilos, match, minutes, priceText, ratingText, share, strength, tripNote } from './labels'
import { effectiveWeights, friendlyReason } from './meeting'
import { travelModes } from './planner'
import { CriterionBars, WeightBars } from './Research'
import { sameChoice } from './rooms'
import { Sheet } from './Sheet'
import { CalendarButton, Fold } from './ui'

const modeNames = Object.fromEntries(travelModes.map(mode => [mode.value, mode.label]))

function PlaceActions({ item, main = false }) {
  return <>
    <CalendarButton place={{ ...item.candidate, meeting_at: item.meeting_at, directions_url: item.directions_url }} />
    <a className={main ? 'primary' : 'secondary'} href={item.directions_url} target="_blank" rel="noreferrer" aria-label={`${item.candidate.name} için yol tarifi`}><ExternalLink size={16} aria-hidden="true" /> Yol tarifi</a>
  </>
}

function GoogleAttribution({ candidate }) {
  if (candidate.provider !== 'google') return null
  return <div className="google-attribution">
    <span translate="no">Google Maps</span>
    {(candidate.attributions || []).map((attribution, index) => /^https:\/\//.test(attribution.providerUri || '')
      ? <a key={index} href={attribution.providerUri} target="_blank" rel="noreferrer">{attribution.provider}</a>
      : <span key={index}>{attribution.provider}</span>)}
  </div>
}

/** What the room says about this place, and the host's button that makes it the decision. */
function CardVote({ choice, vote, busy }) {
  return <div className="card-vote">
    {vote.choices.length > 1 && <strong className="choice-votes">{choice.votes} oy</strong>}
    {vote.decision === choice.id && <span className="pass">Grubun kararı</span>}
    {!vote.decision && vote.decide && <button type="button" className="secondary" disabled={busy} aria-label={`Kararı açıkla: ${choice.name}`} onClick={() => vote.decide(choice.id)}>Kararı açıkla</button>}
  </div>
}

/** The facts that decide between the places; everything else is in the details that the card opens. */
function RecommendationCard({ item, selected, wide, onSelect, vote, busy }) {
  const { candidate, fairness, carbon } = item
  const choice = vote?.choices.find(option => sameChoice(option, item))
  const facts = [ratingText(candidate.rating), priceText(candidate), carbon && `${kilos(carbon.group_co2_kg)} CO₂`].filter(Boolean)
  return <article className={`recommendation-card ${wide && selected ? 'selected' : ''}`}>
    <button type="button" className="card-main" onClick={() => onSelect(item)} aria-pressed={wide ? selected : undefined} aria-haspopup={wide ? undefined : 'dialog'}>
      <span className="card-rank">{item.rank}</span>
      <span className="card-copy">
        <span className="card-title"><h3>{candidate.name}</h3><span className="score">{match(item)} <small>uyum</small></span></span>
        {item.meeting_time && <span className="card-time"><CalendarClock size={16} aria-hidden="true" /><span><span className="sr-only">Önerilen buluşma saati: </span>{item.meeting_time}</span></span>}
        <span className="card-trip"><span>En uzun yol <strong>{minutes(item.t_max_minutes)}</strong>{fairness && <> · fark <strong>{minutes(fairness.spread_minutes)}</strong></>}</span>
          {fairness && <span className={fairness.label === 'Dengesiz' ? 'fairness uneven' : 'fairness'}>{fairness.label}</span>}</span>
        <span className="card-facts">{facts.map(fact => <span key={fact}>{fact}</span>)}{item.accessible_verified && <span>Erişilebilir giriş</span>}</span>
      </span>
    </button>
    {choice && <CardVote choice={choice} vote={vote} busy={busy} />}
    <div className="card-foot"><GoogleAttribution candidate={candidate} /><div className="card-actions"><PlaceActions item={item} /></div></div>
  </article>
}

/** Every compared hour with its longest trip, so "why not 18:00?" can be answered at a glance. */
function TimeStrip({ options, chosen }) {
  return <ul className="time-strip" aria-label="Denenen saatler ve en uzun yol">
    {options.map(({ time, longest_minutes: longest }) => <li key={time} className={time === chosen ? 'chosen' : longest === null ? 'off' : ''}>
      <strong>{time}{time === chosen && <><CheckCircle2 size={14} aria-hidden="true" /><span className="sr-only"> (önerilen)</span></>}</strong> <span>{longest === null ? 'uygun değil' : minutes(longest)}</span>
    </li>)}
  </ul>
}

function ScoreBar({ label, value = 0, effect }) {
  const part = Math.max(0, Math.min(1, value || 0))
  return <div className="score-bar">
    <div><span>{label}{effect !== undefined && <small> · sıralamaya etkisi {share(effect)}</small>}</span><strong>{share(part)} <small>{strength(value || 0)}</small></strong></div>
    <div className="score-track"><i style={{ width: `${part * 100}%` }} /></div>
  </div>
}

const Fact = ({ label, note, children }) => <div><span>{label}{note && <small>{note}</small>}</span><strong>{children}</strong></div>

function When({ item }) {
  return <section>
    <h3>Ne zaman?</h3>
    {item.meeting_time && <p className="detail-time">Önerilen buluşma saati: <strong>{item.meeting_time}</strong><small>Herkesin mekânda olacağı saat.</small></p>}
    {item.time_reason && <p>{item.time_reason}</p>}
    <div className="facts">
      {item.opening_hours && <Fact label="Çalışma saatleri" note="Tatillerde değişebilir.">{item.opening_hours}</Fact>}
      {item.crowd_level && <Fact label="O saatte toplu taşıma" note="Genel saat örüntüsü, canlı veri değil.">{item.crowd_level}</Fact>}
    </div>
  </section>
}

function Trips({ item }) {
  return <section>
    <h3>Kim ne kadar yol gider?</h3>
    <div className="facts">{item.per_user.map(user => <Fact key={user.user_id} note={tripNote(user)}
      label={`${user.label}${user.travel_mode ? ` (${modeNames[user.travel_mode] || user.travel_mode})` : ''}`}>{minutes(user.raw_duration_minutes)}</Fact>)}</div>
    <p className="hint">Ortalama {minutes(item.t_avg_minutes)}. Süreler tahminidir. Yol tarifi yalnızca mekânı açar; başlangıç noktanızı haritada siz seçersiniz.</p>
  </section>
}

function FairAndGreen({ item: { fairness, carbon, accessible_verified: accessible } }) {
  if (!fairness && !carbon) return null
  const note = [fairness && `${minutes(fairness.spread_minutes)} fark`, carbon && `${kilos(carbon.group_co2_kg)} CO₂`].filter(Boolean).join(' · ')
  return <Fold title={<h3>Adalet ve çevre</h3>} note={note}>
    <div className="facts">
      {fairness && <Fact label="En kısa ve en uzun yol arasındaki fark">{minutes(fairness.spread_minutes)} · {fairness.label}</Fact>}
      {carbon && <Fact label="Grubun tahmini karbonu">{kilos(carbon.group_co2_kg)} CO₂</Fact>}
      {carbon && <Fact label="Herkes araçla gelseydi">{kilos(carbon.car_baseline_kg)}{carbon.saved_vs_car_kg > 0 ? ` · şimdi ${kilos(carbon.saved_vs_car_kg)} daha az` : ' · fark yok'}</Fact>}
      {accessible && <Fact label="Erişilebilirlik">Tekerlekli sandalye girişi (Google)</Fact>}
    </div>
    {carbon && <p className="hint">Karbon, rota mesafesi ve ulaşım biçimine göre yapılan bir tahmindir (araç 0,17; toplu taşıma 0,07 kg CO₂/km).</p>}
  </Fold>
}

function Reasons({ item, mobility }) {
  const scores = item.score_breakdown, byCriteria = item.decision_mode === 'criteria_delta'
  const effect = effectiveWeights(item.criterion_weights || { rating: 1, cost: 1, proximity: 1 }, mobility)
  const priceCounts = Number((byCriteria ? item.criterion_weights : item.priority_weights)?.cost || 0) > 0
  return <Fold title={<h3>Neden bu mekân?</h3>} note={`${match(item)} uyum`}>
    <ScoreBar label="Mekân puanı" effect={effect.rating} value={byCriteria ? scores.rating_norm ?? scores.rating_component : scores.quality_norm} />
    <ScoreBar label="Fiyat" effect={effect.cost} value={scores.cost_norm} />
    <ScoreBar label="Herkese yakınlık" effect={effect.proximity} value={byCriteria ? scores.proximity_norm : scores.focus_norm} />
    {effect.fairness > 0 && scores.fairness_score !== undefined && <ScoreBar label="Adil yol süresi" effect={effect.fairness} value={scores.fairness_score} />}
    {effect.carbon > 0 && scores.carbon_norm !== undefined && <ScoreBar label="Düşük karbon" effect={effect.carbon} value={scores.carbon_norm} />}
    {priceCounts && costSourceLabel(item.cost_source).includes('nötr') && <p className="hint">Fiyat verisi bulunmadığı için fiyat bu mekânda ne artı ne eksi sayıldı.</p>}
  </Fold>
}

function Technical({ item, response }) {
  const byCriteria = item.decision_mode === 'criteria_delta'
  return <Fold title={<h3>Teknik ayrıntılar</h3>} note={decisionModeLabel(item.decision_mode)}>
    <p>{item.explanation}</p>
    <p>{item.directions_note}</p>
    {!byCriteria && <ScoreBar label="Adalet-verim skoru" value={item.score_breakdown.report_score} />}
    {item.fairness && <p>Adalet endeksi: {share(item.fairness.jain_index)} (herkes eşit süre gitseydi %100).</p>}
    {byCriteria ? <CriterionBars weights={item.criterion_weights || response.criterion_weights} mobility={response.mobility} />
      : <WeightBars weights={item.effective_weights || response.effective_weights} />}
    <div className="facts">
      <Fact label="Fiyat kaynağı">{costSourceLabel(item.cost_source)}</Fact>
      <Fact label="Yakınlık kaynağı">{focusSourceLabel(item.focus_source)}</Fact>
      <Fact label="Yakınlık modu">{focusModeLabel(item.focus_mode)}</Fact>
      {byCriteria && item.score_breakdown.proximity_contributions.map(person =>
        <Fact key={person.user_id} label={person.label}>{share(person.weight)} / {person.distance_km.toFixed(1)} km</Fact>)}
    </div>
  </Fold>
}

/** Everything about one place, the most asked first: when, who travels how long and leaves when. */
function PlaceDetail({ item, response }) {
  return <div className="place-detail">
    {item.candidate.address && <p className="hint">{item.candidate.address}</p>}
    <p>{friendlyReason(item, response.mobility)}</p>
    {(item.meeting_time || item.opening_hours) && <When item={item} />}
    <Trips item={item} />
    {item.time_options?.length > 1 && <Fold title={<h3>Denenen saatler</h3>} note={`${item.time_options.length} saat`}><TimeStrip options={item.time_options} chosen={item.meeting_time?.slice(-5)} /></Fold>}
    <FairAndGreen item={item} />
    <Reasons item={item} mobility={response.mobility} />
    <Technical item={item} response={response} />
    <GoogleAttribution candidate={item.candidate} />
  </div>
}

export function Recommendations({ items, selected, ...card }) {
  return <div className="recommendation-list">
    {items.map(item => <RecommendationCard key={item.candidate.id} item={item} selected={selected === item} {...card} />)}
  </div>
}

/** The chosen place: beside the cards on a wide screen, elsewhere in a sheet over them. Its two actions never scroll away. */
export function SelectedPlace({ item, response, wide, open, onClose }) {
  const note = `${item.rank}. öneri · ${match(item)} uyum`, actions = <PlaceActions item={item} main />
  const detail = <PlaceDetail item={item} response={response} />
  if (!wide) return <Sheet open={open} onClose={onClose} title={item.candidate.name} note={note} footer={actions}>{detail}</Sheet>
  return <aside className="detail-panel" aria-label="Seçili öneri">
    <header className="sheet-head"><div><span className="sheet-note">{note}</span><h2>{item.candidate.name}</h2></div></header>
    {/* Another place starts at its top again. The keyboard can scroll it, so it can take the focus. */}
    <div className="sheet-body" key={item.candidate.id} role="group" aria-label={`${item.candidate.name} ayrıntıları`} tabIndex={0}>{detail}</div>
    <footer className="sheet-foot">{actions}</footer>
  </aside>
}

/** That the places are samples is always said; notes about the data wait in one line, unless there is nothing else to read. */
export function ResultNotes({ sample, notes, open }) {
  return <>
    {sample && <p className="sample-note"><Info size={16} aria-hidden="true" /> Yerel test verisi: mekânlar ve süreler gerçek Google sonuçları değildir.</p>}
    {notes.length > 0 && <section aria-label="Sonuç notları">{open ? <div className="result-notes">{notes.map(note => <p key={note}>{note}</p>)}</div>
      : <Fold title={`Süreler hakkında ${notes.length} not`}>{notes.map(note => <p key={note}>{note}</p>)}</Fold>}</section>}
  </>
}

export function NoSearchYet({ busy }) {
  return <div className="empty-results">
    <GuideArt scene="result" className="empty-art" />
    <strong>{busy ? 'Öneriler hazırlanıyor' : 'Öneriler burada görünecek'}</strong>
    <p>{!busy && 'Kişileri girip “Buluşma yerini bul”a basın. '}Herkesin ne kadar yol gideceğini birlikte görürsünüz.</p>
  </div>
}

export function NothingFound({ reasons, fixes, busy }) {
  return <div className="empty-results">
    <Route size={30} aria-hidden="true" />
    <strong>Uygun mekân bulunamadı</strong>
    {reasons.length > 0 ? <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
      : <p>Koşullarınız korundu. Fiyat veya zorunlu özellikler doğrulanamıyorsa uygunluk iddia edilmez.</p>}
    <div className="action-row">{fixes.map(([, , label, act]) => <button key={label} type="button" className="secondary" disabled={busy} onClick={act}>{label}</button>)}</div>
  </div>
}
