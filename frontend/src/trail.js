// Steps and sheets live in the browser's history: Back closes a sheet first, then returns to the step before, and only then leaves.
import { createContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'

/** The trail of the page, for a sheet that opens from deep inside it. */
export const Trail = createContext(null)

/** Where the visitor is: { step, sheet }. `go` moves on, `close` takes the open sheet away.
 * A reload stays on its step, so Back still leads the way the visitor came. */
export function useTrail(first) {
  const [place, setPlace] = useState(() => ({ step: history.state?.ortayol?.step || first, sheet: '' }))
  const now = useRef(place), closing = useRef(false), waiting = useRef(null)
  const show = next => { now.current = next; setPlace(next) }

  function go(change) {
    // The browser may still be taking a closed sheet off its history; the next move waits for that.
    if (closing.current) { waiting.current = change; return }
    const next = { ...now.current, sheet: '', ...change }
    if (next.step === now.current.step && !next.sheet) { close(); return }
    if (next.step === now.current.step && next.sheet === now.current.sheet) return
    // Whoever leaves from a sheet does not want to come back to it.
    if (now.current.sheet) history.replaceState({ ortayol: next, pushed: Boolean(history.state?.pushed) }, '')
    else history.pushState({ ortayol: next, pushed: true }, '')
    show(next)
  }

  function close() {
    if (!now.current.sheet) return
    show({ ...now.current, sheet: '' })
    dropSheet()
  }

  /** Takes the entry of a sheet that is no longer open off the history. */
  function dropSheet() {
    if (history.state?.pushed) { closing.current = true; history.back() }
    else history.replaceState({ ortayol: now.current }, '')
  }

  useEffect(() => {
    history.scrollRestoration = 'manual'  // every step opens at its top
    function onPop({ state }) {
      closing.current = false
      if (state?.ortayol) show(state.ortayol)
      const next = waiting.current
      waiting.current = null
      if (next) go(next)
    }
    window.addEventListener('popstate', onPop)
    if (!history.state?.ortayol) history.replaceState({ ortayol: now.current }, '')
    else if (history.state.ortayol.sheet && !closing.current) dropSheet()  // a sheet does not come back with a reload
    return () => { window.removeEventListener('popstate', onPop); history.scrollRestoration = 'auto' }
  }, [])

  return { ...place, go, close }
}

const wide = window.matchMedia('(min-width: 1100px)')
const watchWidth = report => { wide.addEventListener('change', report); return () => wide.removeEventListener('change', report) }
/** Whether the details of a place fit beside the cards; the same width stands in styles.css. */
export const useWide = () => useSyncExternalStore(watchWidth, () => wide.matches)
