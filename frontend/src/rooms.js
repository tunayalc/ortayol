// Saved rooms (name, owner key, join token) and joined-room seat tokens, kept in this browser only.
const ROOMS = 'ortayol-rooms'
const SEATS = 'ortayol-seats'
const OPENED = 'ortayol-open-room'

function read(key) {
  try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value && typeof value === 'object' ? value : null } catch { return null }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Private mode: the room still works for this visit. */ }
}

export function savedRooms() {
  const rooms = read(ROOMS)
  return Array.isArray(rooms) ? rooms.filter(r => r && typeof r.key === 'string' && typeof r.name === 'string') : []
}
export function rememberRoom(room) {
  write(ROOMS, [room, ...savedRooms().filter(r => r.key !== room.key)].slice(0, 20))
}
export function renameSavedRoom(key, name) {
  write(ROOMS, savedRooms().map(r => r.key === key ? { ...r, name } : r))
}
/** Which saved room is open. Kept beside the list, because every tab of this browser shares one open room. */
export function openedRoom() { return read(OPENED)?.key || '' }
export function rememberOpened(key) { write(OPENED, key ? { key } : null) }
export function forgetRoom(key) {
  write(ROOMS, savedRooms().filter(r => r.key !== key))
}

export function seatFor(join) { return read(SEATS)?.[join] || '' }
export function rememberSeat(join, token) { write(SEATS, { ...(read(SEATS) || {}), [join]: token }) }
export function forgetSeat(join) { const seats = { ...(read(SEATS) || {}) }; delete seats[join]; write(SEATS, seats) }

/** A result and a choice of the vote are the same only with the same time. */
export const sameChoice = (choice, item) => choice.id === item.candidate.id && (choice.meeting_time || '') === (item.meeting_time || '')

export function roomLink(join) { return `${location.origin}/#oda=${join}` }

/** What is different between the searched people and the room's current points; never says where anybody is. */
export function roomChanges(people, points) {
  const at = value => String(value ?? '').split(',').map(Number)
  const same = (row, point) => { const [lat, lng] = at(row.value); return lat === point.lat && lng === point.lng }
  const mode = value => value || ''
  const person = (row, point) => row.id && point.id ? row.id === point.id : row.label === point.label
  const left = [...(people || [])]
  const take = test => { const i = left.findIndex(test); return i < 0 ? null : left.splice(i, 1)[0] }
  const rest = points.filter(p => !take(row => person(row, p) && same(row, p) && mode(row.travel_mode) === mode(p.travel_mode)))
  const lines = [], joined = []
  for (const point of rest) {
    const row = take(item => person(item, point))
    if (!row) joined.push(point.label)
    else if (!same(row, point)) lines.push(`${point.label} kişisinin başlangıç noktası değişti.`)
    else lines.push(`${point.label} kişisinin ulaşım şekli değişti.`)
  }
  if (joined.length) lines.push(`Odaya yeni kişi katıldı: ${joined.join(', ')}.`)
  if (left.length) lines.push(`Artık aramada yok: ${left.map(row => row.label).join(', ')}.`)
  return lines
}

/** "15:20" -> "15:20'de": the ending follows the last number that is read aloud. */
export function atTime(time) {
  const [hour, minute] = String(time).split(':').map(Number)
  const number = minute || hour
  const ending = number % 10 ? ['', 'de', 'de', 'te', 'te', 'te', 'da', 'de', 'de', 'da'][number % 10] : { 10: 'da', 20: 'de', 30: 'da', 40: 'ta', 50: 'de' }[number] || 'da'
  return `${time}'${ending}`
}

export function tripText(trip) {
  if (!trip || !Number.isFinite(trip.minutes)) return ''
  return `Yolunuz yaklaşık ${Math.round(trip.minutes)} dk${trip.leave_at ? `, en geç ${atTime(trip.leave_at)} çıkın` : ''}`
}

/** "10:00–22:00" needs a few words around it; "24 saat açık" and "O gün kapalı" speak for themselves. */
export function hoursText(hours) { return !hours ? '' : /^\d\d:/.test(hours) ? `O gün ${hours} arası açık` : hours }

export function httpsLink(url) { return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '' }
