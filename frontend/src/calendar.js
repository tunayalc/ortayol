// "Takvime ekle": a calendar file made on this device. It names the place, the time and the way there; never a person or a trip.
import { httpsLink } from './rooms.js'

const HOURS = 2
const plain = text => String(text).replace(/\\/g, '\\\\').replace(/[;,]/g, '\\$&').replace(/\r?\n/g, '\\n')
const stamp = time => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '')

/** Calendar apps expect lines of at most 75 bytes; the rest continues after a space. */
function fold(line) {
  const encoder = new TextEncoder()
  let out = '', size = 0
  for (const char of line) {
    const bytes = encoder.encode(char).length
    if (size + bytes > 75) { out += '\r\n '; size = 1 }
    out += char; size += bytes
  }
  return out
}

/** `meeting_at` is Turkish time ("2027-01-09T16:00", UTC+3 all year). Empty text when there is no agreed time. */
export function calendarText({ id = '', name, address, meeting_at: at, directions_url: url }, now = Date.now()) {
  const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at || '') ? Date.parse(`${at.slice(0, 16)}:00+03:00`) : NaN
  if (Number.isNaN(start)) return ''
  const link = httpsLink(url)
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ortayol//Bulusma//TR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    // The same place and time keep their id, so adding it twice does not make two entries.
    `UID:${stamp(start)}-${String(id).replace(/[^\w-]/g, '')}@ortayol`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(start + HOURS * 3_600_000)}`,
    `SUMMARY:${plain(`Buluşma: ${name}`)}`, `LOCATION:${plain([name, address].filter(Boolean).join(', '))}`,
    ...(link ? [`DESCRIPTION:${plain(`Yol tarifi: ${link}`)}`, `URL:${link}`] : []),
    'END:VEVENT', 'END:VCALENDAR', ''].map(fold).join('\r\n')
}

export function saveCalendar(place) {
  const url = URL.createObjectURL(new Blob([calendarText(place)], { type: 'text/calendar;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: 'bulusma.ics' })
  document.body.append(link); link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
