import { useEffect, useRef } from 'react'
import { Check, Loader2 } from 'lucide-react'

/** The way through the page. Every step can be opened at any time; the mark says which ones are ready. */
export function StepBar({ label, steps, current, onStep }) {
  return <nav className="step-bar" aria-label={label}><ol>
    {steps.map(({ id, name, ready, state, value }, index) => <li key={id}>
      <button type="button" aria-current={current === id ? 'step' : undefined} onClick={() => onStep(id)}
        aria-label={[...new Set([name, state || (ready ? 'hazır' : 'eksik'), value])].filter(Boolean).join(', ')}>
        <span className={ready ? 'step-mark ready' : 'step-mark'} aria-hidden="true">{ready ? <Check size={16} strokeWidth={3} /> : index + 1}</span>
        <span className="step-name">{name}</span>
        {value && <span className="step-value">{value}</span>}
      </button>
    </li>)}
  </ol></nav>
}

/** One step. The others stay mounted, so nothing that was typed is lost, but nobody meets them. */
export function Step({ id, current, title, action, children }) {
  return <section className="step" id={`${id}-step`} hidden={current !== id} aria-labelledby={`${id}-heading`}>
    <div className="step-head"><h2 id={`${id}-heading`} tabIndex={-1}>{title}</h2>{action}</div>
    {children}
  </section>
}

const pipeline = [['scenario', 'Hazırlık'], ['candidates', 'Mekânlar'], ['routes', 'Yol süreleri'], ['recommend', 'Sıralama']]
export const busyLabels = {
  scenario: 'Arama hazırlanıyor',
  parse: 'Konumlar doğrulanıyor',
  candidates: 'Mekânlar aranıyor',
  routes: 'Yol süreleri hesaplanıyor',
  recommend: 'Mekânlar sıralanıyor',
  experiment: 'Deney çalışıyor',
  delete: 'Arama siliniyor',
}

export function Progress({ busy }) {
  const active = pipeline.findIndex(([id]) => id === (busy === 'parse' ? 'scenario' : busy))
  return <div className="progress">
    <p><Loader2 size={18} className="spin" aria-hidden="true" /> {busyLabels[busy] || 'Çalışıyor'}</p>
    {active >= 0 && <ol className="progress-rail" aria-label="Akış durumu">{pipeline.map(([id, label], index) =>
      <li key={id} className={index < active ? 'done' : index === active ? 'active' : ''} aria-current={index === active ? 'step' : undefined}>{label}</li>)}</ol>}
  </div>
}

/** The next action, always at the bottom of the screen, with what stands in its way right above it.
 * It takes the focus while its button works, because the button itself makes room for the progress. */
export function ActionBar({ message, children }) {
  const bar = useRef(null)
  // Its height changes with the message. The page keeps that much free, so a field that takes the focus never stops behind it.
  useEffect(() => {
    const page = document.documentElement, element = bar.current
    const watch = new ResizeObserver(() => page.style.setProperty('--action-bar', `${element.offsetHeight}px`))
    watch.observe(element)
    return () => { watch.disconnect(); page.style.removeProperty('--action-bar') }
  }, [])
  return <div ref={bar} className="action-bar" id="action-bar" role="group" aria-label="Sonraki adım" tabIndex={-1}>{message}<div className="action-buttons">{children}</div></div>
}
