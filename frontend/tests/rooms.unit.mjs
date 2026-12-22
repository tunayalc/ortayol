import assert from 'node:assert/strict'
import test from 'node:test'
import { atTime, hoursText, httpsLink, roomChanges, tripText } from '../src/rooms.js'

const row = (label, value, travel_mode = '') => ({ label, value, travel_mode, delta_weight: 1 })
const point = (label, lat, lng, travel_mode = null) => ({ label, lat, lng, travel_mode })

test('room changes name the person and the kind of change, never the place', () => {
  const people = [row('Ayşe', '39.92,32.85', 'transit'), row('Burak', '39.93,32.86')]
  assert.deepEqual(roomChanges(people, [point('Ayşe', 39.92, 32.85, 'transit'), point('Burak', 39.93, 32.86)]), [])
  const lines = roomChanges(people, [point('Ayşe', 39.8, 32.7, 'transit'), point('Zeynep', 39.95, 32.8)])
  assert.deepEqual(lines, ['Ayşe kişisinin başlangıç noktası değişti.', 'Odaya yeni kişi katıldı: Zeynep.', 'Artık aramada yok: Burak.'])
  assert.doesNotMatch(lines.join(' '), /\d/)
  assert.deepEqual(roomChanges(people, [point('Ayşe', 39.92, 32.85, 'walking'), point('Burak', 39.93, 32.86)]), ['Ayşe kişisinin ulaşım şekli değişti.'])
})

test('two people with the same name are compared one by one', () => {
  const people = [row('Ali', '1,1'), row('Ali', '2,2')]
  assert.deepEqual(roomChanges(people, [point('Ali', 1, 1), point('Ali', 2, 2)]), [])
  assert.deepEqual(roomChanges(people, [point('Ali', 1, 1), point('Ali', 3, 3)]), ['Ali kişisinin başlangıç noktası değişti.'])
})

test('times take the ending of the number that is read last', () => {
  assert.deepEqual(['15:20', '15:30', '15:40', '15:50', '15:10', '15:00', '20:00', '09:05', '16:00', '00:00', '15:59', '14:03'].map(atTime),
    ["15:20'de", "15:30'da", "15:40'ta", "15:50'de", "15:10'da", "15:00'te", "20:00'de", "09:05'te", "16:00'da", "00:00'da", "15:59'da", "14:03'te"])
  assert.equal(tripText({ minutes: 24.4, leave_at: '15:20' }), "Yolunuz yaklaşık 24 dk, en geç 15:20'de çıkın")
  assert.equal(tripText({ minutes: 24.4, leave_at: null }), 'Yolunuz yaklaşık 24 dk')
  assert.equal(tripText(null), '')
  assert.deepEqual(['10:00–22:00', '24 saat açık', 'O gün kapalı', null, undefined].map(hoursText), ['O gün 10:00–22:00 arası açık', '24 saat açık', 'O gün kapalı', '', ''])
})

test('only https links are opened', () => {
  assert.equal(httpsLink('https://www.google.com/maps/dir/?api=1'), 'https://www.google.com/maps/dir/?api=1')
  for (const url of ['javascript:alert(1)', 'http://example.com', '', null, undefined]) assert.equal(httpsLink(url), '')
})
