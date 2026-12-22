import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarText } from '../src/calendar.js'

const place = { id: 'ChIJ_x-1', name: 'Kafe; Çınar, Bahçe', address: 'Atatürk Cad. 1, Çankaya', meeting_at: '2027-01-09T16:00', directions_url: 'https://www.google.com/maps/dir/?api=1&destination=1' }
const lines = text => text.replaceAll('\r\n ', '').split('\r\n')

test('the calendar entry is two hours long, in Turkish time, with the place and the way there', () => {
  const text = calendarText(place, Date.parse('2027-01-02T08:00:00Z')), all = lines(text)
  for (const line of ['UID:20270109T130000Z-ChIJ_x-1@ortayol', 'DTSTAMP:20270102T080000Z', 'DTSTART:20270109T130000Z', 'DTEND:20270109T150000Z', 'SUMMARY:Buluşma: Kafe\\; Çınar\\, Bahçe',
    'LOCATION:Kafe\\; Çınar\\, Bahçe\\, Atatürk Cad. 1\\, Çankaya', `URL:${place.directions_url}`]) assert.ok(all.includes(line), line)
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\n') && text.endsWith('END:VCALENDAR\r\n'))
  // Midnight in Turkey is still the day before in UTC.
  assert.ok(lines(calendarText({ ...place, meeting_at: '2027-01-09T00:30' })).includes('DTSTART:20270108T213000Z'))
})
test('long lines are folded without breaking a letter; a doubtful link is left out', () => {
  const long = calendarText({ ...place, name: 'Şğüıöç '.repeat(30).trim(), directions_url: 'javascript:alert(1)' })
  for (const line of long.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75)
  assert.ok(lines(long).includes(`SUMMARY:Buluşma: ${'Şğüıöç '.repeat(30).trim()}`))
  assert.doesNotMatch(long, /javascript|URL:|DESCRIPTION/)
})
test('without a time there is nothing to add', () => {
  for (const meeting_at of [null, undefined, '', 'Cumartesi 16:00']) assert.equal(calendarText({ ...place, meeting_at }), '')
})
