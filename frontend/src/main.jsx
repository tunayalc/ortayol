import React, { Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { Guest, RoomGuest } from './GroupInvite'
import { Consented } from './ConsentGate'
import './styles.css'

/** A page that was opened before an update asks for files that are gone. Loading it again brings the new ones. If it was
 * already loaded again, there is no connection or the visitor has gone back to the search, the visitor decides. */
function CityPanelMissing() {
  return <main className="guest-page"><span className="eyebrow">Ortayol</span><h1>Şehir paneli açılamadı</h1>
    <p role="alert">Bağlantınızı denetleyip sayfayı yenileyin.</p>
    <button type="button" className="primary" onClick={() => location.reload()}>Sayfayı yenile</button><a href="/">Ortayol ana sayfa</a></main>
}
const CityPanel = lazy(() => import('./CityPanel').catch(() => {  // the map library loads only on this page
  if (location.hash !== '#sehir' || !navigator.onLine || performance.getEntriesByType('navigation')[0]?.type === 'reload') return { default: CityPanelMissing }
  location.reload()
  return new Promise(() => {})
}))

// Room, invitation and city pages have no theme button: they follow the saved choice or the device.
function savedTheme() {
  try { const saved = window.localStorage.getItem('ortayol-theme'); if (saved === 'light' || saved === 'dark') return saved } catch { /* storage may be blocked */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
document.documentElement.dataset.theme = savedTheme()

const root = createRoot(document.getElementById('root'))
function render() {
const invite = /^#davet=([A-Za-z0-9_-]{43})$/.exec(location.hash)
const room = /^#oda=([A-Za-z0-9_-]{43})$/.exec(location.hash)
root.render(
  <React.StrictMode>
    {location.hash === '#sehir' ? <Suspense fallback={<p role="status">Yükleniyor…</p>}><CityPanel /></Suspense> : <Consented>{room ? <RoomGuest key={room[1]} join={room[1]} /> : invite ? <Guest key={invite[1]} token={invite[1]} /> : <App />}</Consented>}
  </React.StrictMode>,
)
}
render()
window.addEventListener('hashchange', render)
