import { useEffect, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Sheet } from './Sheet'

const GUIDE_KEY = 'ortayol-guide'
const GUIDE_VERSION = '2'

export function guideSeen() {
  try { return window.localStorage.getItem(GUIDE_KEY) === GUIDE_VERSION } catch { return true }
}

function markSeen() {
  try { window.localStorage.setItem(GUIDE_KEY, GUIDE_VERSION) } catch { /* shown again next time */ }
}

const guideSteps = [
  {
    art: 'where',
    title: 'Nerede, ne yapacaksınız?',
    text: 'Şehri ve ne yapmak istediğinizi seçin: kafe, restoran, sinema… “Tüm türler” hepsini gösterir. Gün ve saat aralığı da verirseniz Ortayol herkes için uygun buluşma saatini önerir.',
  },
  {
    art: 'who',
    title: 'Kimler geliyor?',
    text: 'Herkesin yerini kendiniz yazın ya da bir oda kurup bağlantıyı paylaşın: herkes kendi yerini ekler, kimse başkasının konumunu görmez. Basamaksız erişim gerekiyorsa işaretleyin. Sonra alttaki “Buluşma yerini bul”a basabilirsiniz.',
  },
  {
    art: 'prefs',
    title: 'Neye önem veriyorsunuz?',
    text: 'Bu adım isteğe bağlıdır. Dengeli, puan, fiyat ya da yakınlık: tek dokunuşla seçin. Herkese adil yol süresi baştan “Önemli”dir; bunu ve düşük karbonu değiştirebilir, isteğinizi kendi cümlenizle yazabilirsiniz.',
  },
  {
    art: 'result',
    title: 'Herkese uygun yeri görün',
    text: 'Arama bitince “Öneriler” açılır. Bir mekâna dokunun: kimin ne kadar yol gideceğini ve en geç kaçta çıkacağını görürsünüz. Oda kurduysanız oylama ve karar da buradadır. Üstteki adımlardan istediğiniz zaman geri dönebilirsiniz.',
  },
]

/** Small drawings for the guide and empty states. Colors come from the theme variables. */
export function GuideArt({ scene, className = 'guide-art' }) {
  const common = { className, viewBox: '0 0 280 160', role: 'img', 'aria-hidden': true }
  if (scene === 'where') return <svg {...common}>
    <defs><clipPath id="guide-map"><rect x="8" y="8" width="264" height="144" rx="18" /></clipPath></defs>
    <rect x="8" y="8" width="264" height="144" rx="18" fill="var(--surface-low)" />
    <g clipPath="url(#guide-map)">
      <path d="M0 96 C70 76 110 120 170 90 S250 62 280 74" fill="none" stroke="var(--border)" strokeWidth="10" />
      <path d="M96 0 C104 52 82 96 110 160" fill="none" stroke="var(--border)" strokeWidth="8" />
    </g>
    <path d="M140 30c-15 0-27 12-27 27 0 20 27 46 27 46s27-26 27-46c0-15-12-27-27-27z" fill="var(--primary)" />
    <circle cx="140" cy="57" r="10" fill="var(--surface)" />
    {[['Kafe', 26, 118], ['Restoran', 104, 124], ['Sinema', 196, 118]].map(([label, x, y]) => <g key={label}>
      <rect x={x} y={y} width={label.length * 7.4 + 22} height="24" rx="12" fill="var(--surface)" stroke="var(--primary)" strokeWidth="1.5" />
      <text x={x + 11} y={y + 16} fontSize="12" fontWeight="600" fill="var(--primary-text)">{label}</text>
    </g>)}
  </svg>
  if (scene === 'who') return <svg {...common}>
    <rect x="8" y="8" width="264" height="144" rx="18" fill="var(--surface-low)" />
    {[[52, 44, 'A'], [228, 44, 'M'], [52, 118, 'D'], [228, 118, 'E']].map(([x, y]) => <path key={`${x}${y}`} d={`M${x} ${y} L140 80`} stroke="var(--border-strong)" strokeWidth="1.5" strokeDasharray="4 5" />)}
    <rect x="86" y="62" width="108" height="36" rx="18" fill="var(--primary)" />
    <text x="140" y="85" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--on-primary)">Oda bağlantısı</text>
    {[[52, 44, 'A'], [228, 44, 'M'], [52, 118, 'D'], [228, 118, 'E']].map(([x, y, initial], i) => <g key={initial}>
      <circle cx={x} cy={y} r="19" fill={i % 2 ? 'var(--surface)' : 'var(--accent-bg)'} stroke="var(--primary)" strokeWidth="2" />
      <text x={x} y={y + 5} textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--primary-text)">{initial}</text>
    </g>)}
  </svg>
  if (scene === 'prefs') return <svg {...common}>
    <rect x="8" y="8" width="264" height="144" rx="18" fill="var(--surface-low)" />
    {[['Puan', 0.62, 34], ['Fiyat', 0.82, 64], ['Yakınlık', 0.46, 94]].map(([label, value, y]) => <g key={label}>
      <text x="28" y={y + 4} fontSize="12" fontWeight="600" fill="var(--secondary)">{label}</text>
      <rect x="92" y={y - 3} width="150" height="7" rx="3.5" fill="var(--border)" />
      <rect x="92" y={y - 3} width={150 * value} height="7" rx="3.5" fill="var(--primary)" />
      <circle cx={92 + 150 * value} cy={y + 0.5} r="8" fill="var(--surface)" stroke="var(--primary)" strokeWidth="2.5" />
    </g>)}
    <rect x="28" y="114" width="214" height="28" rx="14" fill="var(--surface)" stroke="var(--border-strong)" />
    <text x="44" y="132" fontSize="12" fill="var(--secondary)">“Sakin ve uygun fiyatlı olsun”</text>
  </svg>
  return <svg {...common}>
    <rect x="8" y="8" width="264" height="144" rx="18" fill="var(--surface-low)" />
    {[[40, 36], [244, 44], [56, 132], [236, 128]].map(([x, y]) => <g key={`${x}${y}`}>
      <path d={`M${x} ${y} Q${(x + 140) / 2} ${y > 80 ? 70 : 100} 140 82`} fill="none" stroke="var(--primary)" strokeWidth="2" strokeDasharray="5 5" opacity="0.7" />
      <circle cx={x} cy={y} r="9" fill="var(--surface)" stroke="var(--primary)" strokeWidth="2.5" />
    </g>)}
    <path d="M140 46c-13 0-23 10-23 23 0 17 23 39 23 39s23-22 23-39c0-13-10-23-23-23z" fill="var(--primary)" />
    <circle cx="140" cy="69" r="8" fill="var(--surface)" />
    <rect x="100" y="14" width="80" height="26" rx="13" fill="var(--surface)" stroke="var(--primary)" strokeWidth="1.5" />
    <text x="140" y="31" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--primary-text)">%92 uyum</text>
  </svg>
}

/** First-launch walkthrough. It can be skipped and reopened from the header. */
export function HowTo({ open, onClose }) {
  const [index, setIndex] = useState(0)
  const { art, title, text } = guideSteps[index]
  const last = index === guideSteps.length - 1
  // However it is closed, also with the browser's Back button: it was seen, and next time it starts at the beginning.
  useEffect(() => {
    if (!open) return
    return () => { markSeen(); setIndex(0) }
  }, [open])
  return <Sheet open={open} onClose={onClose} className="short" title={title} note={`Nasıl kullanılır? · ${index + 1}/${guideSteps.length}`} closeLabel="Rehberi kapat"
    footer={<>
      {index > 0 ? <button type="button" className="secondary" onClick={() => setIndex(index - 1)}><ChevronLeft size={16} aria-hidden="true" /> Geri</button>
        : <button type="button" className="text-button" onClick={onClose}>Atla</button>}
      <button type="button" className="primary" onClick={() => last ? onClose() : setIndex(index + 1)}>{last ? 'Başlayalım' : 'İleri'}</button>
    </>}>
    <GuideArt scene={art} />
    <p>{text}</p>
  </Sheet>
}
