import { useState } from 'react'
import { BarChart3, Loader2 } from 'lucide-react'
import { decisionModeLabel, share } from './labels'
import { effectiveWeights } from './meeting'
import { Fold } from './ui'

const reportDraft = [
  'Amaç: Ortayol bir grup için hem yeri hem saati önerir. Kullanıcı mekân puanı, fiyat ve kişilere yakınlığın ağırlığını, bunların üstüne herkese adil yol süresi ile düşük karbonun önceliğini kendisi seçer.',
  'Kişi konumları: Yer adı, Google Maps bağlantısı veya koordinatla girilir ya da odada her üye kendi yerini ekler. Gerçek konumlar yalnızca oturum boyunca sunucu belleğinde tutulur; bağlantılar ve yol süreleri kalıcı veritabanına yazılmaz.',
  'Puanlama: score = (1 − f − c) × (w_puan × puan + w_fiyat × fiyat + w_yakınlık × yakınlık) + f × adalet + c × karbon. f ve c adalet ile karbon önceliğinin payıdır. Adalet, en uzun yolun diğer mekânlara göre kısalığı ile sürelerin eşit paylaşımının (Jain endeksi) ortalamasıdır; ağırlığı yüksek kişinin dakikası daha çok sayılır. Kalabalık saatlerden kaçınma seçilirse skor yoğun saatlerde düşürülür.',
  'Buluşma saati: Seçilen aralıktaki her saat için herkesin o saatte mekânda olacağı yolculuk hesaplanır. Her mekânda en uzun ve ortalama yolu en kısa tutan saat seçilir, sonra mekânlar sıralanır. Saatler yalnızca açık sefer verisi olan şehirlerde ve toplu taşımayla gelenler için karşılaştırılır.',
  'Veri kaynakları: Mekânlar, puanlar, fiyat seviyeleri, çalışma saatleri ve araç, yürüme, bisiklet süreleri Google Haritalar\'dan; saat aralığı seçildiğinde toplu taşıma süreleri belediyelerin açık sefer verisinden (GTFS) gelir. Sefer verisi gecikmeleri içermez. Karbon, mesafe ve ulaşım biçimine göre tahmindir; yoğun saatler genel bir örüntüdür, canlı veri değildir.',
  'Karşılaştırma: Önerilen mekân; rastgele seçim ortalaması, coğrafi merkez, en kısa toplam süre ve en kısa en uzun yol yöntemlerinin seçtikleriyle aynı buluşma saatinde karşılaştırılır. En uzun, ortalama ve toplam süre ile varyans birlikte verilir. Tek bir arama genel bir başarı kanıtı değildir.',
  'Sınırlar: Fiyat bilinmiyorsa nötr sayılır. Basamaksız giriş yalnızca Google\'da bildirilmişse doğrulanmış kabul edilir. Yol tarifi bağlantısı yalnızca hedef mekânı içerir.',
]

const Bars = ({ rows }) => <div className="weight-bars">{rows.map(([label, value]) => <span key={label} style={{ '--w': `${value * 100}%` }}>{label} {share(value)}</span>)}</div>

export function WeightBars({ weights }) {
  return weights ? <Bars rows={[['Adalet', weights.fairness], ['Verim', weights.efficiency], ['Kalite', weights.quality]]} /> : null
}

/** How the score was really divided: fairness and carbon first, the profile shares what is left. */
export function CriterionBars({ weights, mobility }) {
  if (!weights) return null
  const real = effectiveWeights(weights, mobility)
  return <Bars rows={[['Puan', real.rating], ['Fiyat', real.cost], ['Yakınlık', real.proximity],
    ...[['Adil yol süresi', real.fairness], ['Düşük karbon', real.carbon]].filter(([, value]) => value > 0)]} />
}

const percent = value => value === null || value === undefined ? '-' : `${value > 0 ? '+' : ''}${Number(value).toFixed(1)}%`

function ExperimentPanel({ experiment }) {
  if (!experiment) return <p className="hint">“Deney” ile önerilen mekân, basit seçim yöntemleriyle aynı arama üzerinde karşılaştırılır.</p>
  const targetOf = method => (experiment.target_checks || []).find(row => row.baseline_method === method)
  return <div className="comparison-view">
    <strong>{experiment.selected_model_candidate}</strong>
    <p>{experiment.summary}</p>
    <p className="hint">Ağırlıklarınız ve önceliklerinizle seçilen mekân, aynı kişiler ve bulunan aynı mekânlar içinde basit yöntemlerin seçecekleriyle karşılaştırılır. Buluşma saati önerildiyse bütün yöntemler o saatte ölçülür. Sonuç yalnızca bu aramayı anlatır; adalet, karbon veya fiyatı öne aldıysanız süreler başka bir yöntemde daha kısa çıkabilir.</p>
    <div className="method-grid">
      {experiment.baselines.map(row => {
        const targets = targetOf(row.method)
        return <div className="method" key={row.method}>
          <strong>{row.method}</strong>
          <span>{row.candidate_name}{row.repeat_count ? ` (${row.repeat_count} tekrar)` : ''}</span>
          <div className="tags">
            <span>Ort. {row.t_avg_minutes.toFixed(1)} dk</span><span>Toplam {row.t_sum_minutes.toFixed(1)} dk</span>
            <span>Maks. {row.t_max_minutes.toFixed(1)} dk</span><span>Var. {row.variance_minutes.toFixed(1)}</span>
          </div>
          <div className="tags">
            <span className={row.delta_t_max_pct && row.delta_t_max_pct < 0 ? 'good' : 'weak'}>maks. {percent(row.delta_t_max_pct)}</span>
            <span>ort. {percent(row.delta_t_avg_pct)}</span><span>var. {percent(row.delta_variance_pct)}</span>
          </div>
          {targets && <div className="tags">
            <span className={targets.max_duration_target_met ? 'good' : 'weak'}>maks. hedefi</span>
            <span className={targets.average_duration_target_met ? 'good' : 'weak'}>ort. hedefi</span>
            <span className={targets.variance_target_met ? 'good' : 'weak'}>varyans hedefi</span>
          </div>}
        </div>
      })}
    </div>
    <div className="method-grid">
      {experiment.statistics.map(stat => <div className="method" key={stat.baseline_method}>
        <strong>{stat.baseline_method}</strong>
        <span>{stat.interpretation}</span>
        <div className="tags"><span>W: {stat.wilcoxon_w ?? '-'}</span><span>p: {stat.approximate_p_value ?? '-'}</span><span>d: {stat.effect_size_dz ?? '-'}</span></div>
      </div>)}
    </div>
  </div>
}

const decimal = value => Number(value || 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The formula with this result's own numbers, so the score on the first card can be checked by hand. */
function ScoreFormula({ item, mobility }) {
  const b = item.score_breakdown, w = item.criterion_weights, f = (mobility?.fairness || 0) / 100, c = (mobility?.carbon || 0) / 100
  const crowd = mobility?.avoid_crowds && b.crowd_norm !== undefined ? ` × ${decimal(b.crowd_norm)}` : ''
  const sum = `${decimal(1 - f - c)} × (${decimal(w.rating)} × ${decimal(b.rating_norm)} + ${decimal(w.cost)} × ${decimal(b.cost_norm)} + ${decimal(w.proximity)} × ${decimal(b.proximity_norm)})`
    + ` + ${decimal(f)} × ${decimal(b.fairness_score)} + ${decimal(c)} × ${decimal(b.carbon_norm)}`
  return <p>1. öneri, {item.candidate.name}: <code>{crowd ? `[${sum}]${crowd}` : sum} ≈ {decimal(item.score)}</code></p>
}

function ModelDetail({ response }) {
  const first = response?.recommendations[0]
  return <div className="model-view">
    <h3>Karar sırası</h3>
    <ol>
      <li>Seçilen türlerde, kişilerin ortasındaki bölgede mekân aranır; açık sefer verisi kullanılıyorsa herkesin çabuk ulaştığı bölge tercih edilir.</li>
      <li>Saat aralığı seçildiyse ve şehirde açık sefer verisi varsa her saat denenir; her mekân için en uzun ve ortalama yolu en kısa tutan saat seçilir.</li>
      <li>Puan, fiyat, yakınlık, adalet ve karbon 0 ile 1 arasına getirilir. Yakınlıkta ve adalette kişi ağırlıkları kullanılır.</li>
      <li>Değerler ağırlıklarla toplanır ve mekânlar sıralanır.</li>
    </ol>
    <h3>Seçim ağırlıkları</h3>
    <CriterionBars weights={response?.criterion_weights} mobility={response?.mobility} />
    <p>{response ? `Karar modu: ${decisionModeLabel(response.decision_mode)}` : 'Henüz arama yapılmadı.'}</p>
    <h3>Formül</h3>
    <code>score = (1 − f − c) × (w_puan × puan + w_fiyat × fiyat + w_yakınlık × yakınlık) + f × adalet + c × karbon</code>
    <p>f: adil yol süresi önceliği, c: düşük karbon önceliği. Kalabalık saatlerden kaçınma seçildiyse sonuç, yoğun saatlerde düşen bir katsayıyla çarpılır.</p>
    {first?.decision_mode === 'criteria_delta' && <ScoreFormula item={first} mobility={response.mobility} />}
  </div>
}

function Summary({ response, typedPlaces }) {
  return <div className="model-view">
    <h3>Tercih sonucu</h3>
    <p>{response ? `Bu sonuçların karar modu: ${decisionModeLabel(response.decision_mode)}. Aşağıdaki ağırlıklar sonuçla birlikte hesaplandı.` : 'Henüz sonuç yok.'}</p>
    {typedPlaces && <p className="hint">Bu senaryo oturumluk tutulur; ham kişi linkleri ve rota metrikleri kalıcı veritabanına yazılmaz.</p>}
    <CriterionBars weights={response?.criterion_weights} mobility={response?.mobility} />
  </div>
}

const views = [['summary', 'Öneri özeti'], ['compare', 'Karşılaştır'], ['model', 'Model detayı'], ['report', 'Yöntem']]

/** How the result came about, for those who want to check it. */
export function Research({ response, experiment, typedPlaces, outdated, busy, onExperiment }) {
  const [view, setView] = useState('summary')
  return <Fold title="Araştırma ayrıntıları">
    <div className="tabs">
      {views.map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
      <button type="button" className="secondary" disabled={!response?.recommendations.length || outdated || (Boolean(busy) && busy !== 'experiment')} aria-disabled={busy === 'experiment' || undefined} title={outdated ? 'Önce sonuçları güncelleyin' : undefined}
        onClick={async () => { if (await onExperiment()) setView('compare') }}>
        {busy === 'experiment' ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <BarChart3 size={16} aria-hidden="true" />} Deney</button>
    </div>
    {view === 'summary' && <Summary response={response} typedPlaces={typedPlaces} />}
    {view === 'compare' && <ExperimentPanel experiment={experiment} />}
    {view === 'model' && <ModelDetail response={response} />}
    {view === 'report' && reportDraft.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
  </Fold>
}
