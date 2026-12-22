// Meeting time, extra priorities and the plain sentences built from them. No React here: covered by unit tests.
import { categoryNames } from './catalog.js'

export const MAX_DAYS_AHEAD = 60
const MAX_STEPS = 17
const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi']
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']
export const stepOptions = [[30, '30 dakikada bir'], [60, 'Saatte bir'], [120, 'İki saatte bir']]
export const featureNames = { quiet: 'Sessizlik', accessible: 'Erişilebilirlik', alcohol_free: 'Alkolsüz mekân' }

const minutesOf = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
export const clock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** Day and minute in Turkey (UTC+3 all year): the meeting is there, whatever zone this device is set to. */
export function turkeyNow(now = Date.now()) {
  const local = new Date(Number(now) + 3 * 3_600_000)
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() }
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

export function defaultWindow(today = turkeyNow().date) {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
  return { date: addDays(today, (6 - weekday + 7) % 7 || 7), start: '14:00', end: '19:00', step_minutes: 60 }
}

/** The times that will really be compared: the server skips those that have passed or are minutes away. */
export function usableSlots(window, now = turkeyNow()) {
  const out = []
  for (let at = minutesOf(window.start); at <= minutesOf(window.end); at += window.step_minutes) {
    if (window.date > now.date || at >= now.minutes + 15) out.push(clock(at))
  }
  return out
}

/** What must be corrected before a search, and in which field; null when the window can be sent. */
export function windowProblem(window, now = turkeyNow()) {
  if (!window) return null
  const { date, start, end, step_minutes: step } = window
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { field: 'date', text: 'Buluşma gününü seçin.' }
  if (date < now.date) return { field: 'date', text: 'Seçtiğiniz gün geçti. Bugün veya sonrası için bir gün seçin.' }
  if (date > addDays(now.date, MAX_DAYS_AHEAD)) return { field: 'date', text: `En fazla ${MAX_DAYS_AHEAD} gün sonrasını seçebilirsiniz.` }
  if (!start) return { field: 'start', text: 'En erken buluşma saatini yazın.' }
  if (!end) return { field: 'end', text: 'En geç buluşma saatini yazın.' }
  if (end <= start) return { field: 'end', text: 'En geç saat, en erken saatten sonra olmalı. Gece yarısını geçen aralıklarda en geç 23:59 yazın.' }
  if ((minutesOf(end) - minutesOf(start)) / step > MAX_STEPS) return { field: 'step', text: 'Bu aralıkta çok fazla saat var. Aralığı daraltın veya saatleri daha seyrek deneyin.' }
  if (!usableSlots(window, now).length) return { field: 'start', text: 'Bu saat aralığı bugün için geçti. Daha geç bir saat veya başka bir gün seçin.' }
  return null
}

/** A wider window around the same day, or null when there is nothing left to widen. */
export function widerWindow(window) {
  const start = window.start < '10:00' ? window.start : '10:00', end = window.end > '22:00' ? window.end : '22:00'
  if (start === window.start && end === window.end) return null
  const step = stepOptions.map(([value]) => value).find(value => value >= window.step_minutes && (minutesOf(end) - minutesOf(start)) / value <= MAX_STEPS)
  return { ...window, start, end, step_minutes: step || 120 }
}

function windowLabel({ date, start, end, step_minutes: step }) {
  if (!date || !start || !end) return 'eksik'
  const day = new Date(`${date}T00:00:00Z`)
  const every = stepOptions.find(([value]) => value === step)?.[1] || `${step} dakikada bir`
  return `${DAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}, ${start}–${end}, ${every.toLocaleLowerCase('tr')}`
}

// ---- Extra priorities: how much an even share of travel time and low carbon count, on top of the profile.
export const priorityLevels = [[0, 'Önemsiz'], [30, 'Önemli'], [50, 'Çok önemli']]
export const initialMobility = { fairness: 30, carbon: 0, avoid_crowds: false }
export const levelOf = value => value >= 50 ? 50 : value > 0 ? 30 : 0
const levelName = value => priorityLevels.find(([level]) => level === levelOf(value))[1]

/** Together they may take at most 80 of 100, so when one is "Çok önemli" the other is at most "Önemli". */
export function withPriority(mobility, key, level) {
  const other = key === 'fairness' ? 'carbon' : 'fairness'
  return { ...mobility, [key]: level, [other]: level >= 50 ? Math.min(mobility[other], 30) : mobility[other] }
}

export function checkedMobility(value) {
  if (!value || ![value.fairness, value.carbon].every(n => Number.isFinite(n) && n >= 0) || value.fairness + value.carbon > 80) return null
  return { fairness: value.fairness, carbon: value.carbon, avoid_crowds: value.avoid_crowds === true }
}

// ---- Settings that came from a Turkish wish or a plan

/** The search settings after a wish is applied. What the answer leaves open keeps the form's value. */
export function wishSettings(suggestion, form) {
  const conditions = suggestion.conditions || form.conditions
  const windowChanged = suggestion.changed_fields?.includes('time_window')
  return {
    criterion_weights: suggestion.criterion_weights,
    participant_proximity_weights: suggestion.participant_proximity_weights,
    min_rating: suggestion.min_rating ?? null,
    max_duration_minutes: suggestion.max_duration_minutes ?? null,
    conditions,
    mobility: checkedMobility(suggestion.mobility) || form.mobility,
    accessible: (suggestion.accessible ?? form.accessible) || Boolean(conditions.required_features?.includes('accessible')),
    time_window: suggestion.time_window || (windowChanged ? null : form.time_window),
  }
}

/** Venues and routes were chosen for these two, so results cannot simply be sorted again. */
export function needsNewSearch(before, after) {
  return before.accessible !== after.accessible || Boolean(before.time_window) !== Boolean(after.time_window)
}

const criteria = { rating: 'Mekân puanı', cost: 'Fiyat uygunluğu', proximity: 'Kişilere yakınlık' }
const money = limit => limit ? `${limit.scope === 'group' ? 'tüm grup için toplam' : 'kişi başına'} ${Number(limit.amount).toLocaleString('tr-TR')} TL` : 'sınır yok'
const number = value => Number(value).toLocaleString('tr-TR')

/** Every setting a wish would change, one plain line each. */
export function describeChanges(before, after, people = []) {
  const lines = []
  const add = (label, from, to) => { if (from !== to) lines.push(`${label}: ${to} (şu an ${from})`) }
  if (!after.time_window && before.time_window) lines.push('Saat aralığı kaldırılacak')
  else if (after.time_window) add('Saat aralığı', before.time_window ? windowLabel(before.time_window) : 'seçili değil', windowLabel(after.time_window))
  add('Herkese adil yol süresi', levelName(before.mobility.fairness), levelName(after.mobility.fairness))
  add('Düşük karbon', levelName(before.mobility.carbon), levelName(after.mobility.carbon))
  add('Kalabalık saatlerden kaçınma', before.mobility.avoid_crowds ? 'açık' : 'kapalı', after.mobility.avoid_crowds ? 'açık' : 'kapalı')
  add('Basamaksız erişim', before.accessible ? 'gerekli' : 'gerekli değil', after.accessible ? 'gerekli' : 'gerekli değil')
  for (const [key, label] of Object.entries(criteria)) add(`${label} ağırlığı`, number(before.criterion_weights[key]), number(after.criterion_weights[key]))
  for (const person of people) {
    add(`${person.label} ağırlığı`, `${number(person.delta_weight)}×`, `${number(after.participant_proximity_weights?.[person.id] ?? person.delta_weight)}×`)
  }
  const limit = (value, unit) => value === null ? 'sınır yok' : `${number(value)}${unit}`
  add('En az puan', limit(before.min_rating, ''), limit(after.min_rating, ''))
  add('En fazla süre', limit(before.max_duration_minutes, ' dk'), limit(after.max_duration_minutes, ' dk'))
  add('Bütçe', money(before.conditions.budget_limit), money(after.conditions.budget_limit))
  const compare = (key, added, removed, shown = () => true) => {
    const [from, to] = [before, after].map(form => (form.conditions[key] || []).filter(shown))
    to.filter(id => !from.includes(id)).forEach(id => lines.push(added(id)))
    from.filter(id => !to.includes(id)).forEach(id => lines.push(removed(id)))
  }
  compare('excluded_categories', id => `${categoryNames[id]} olmayacak`, id => `${categoryNames[id]} yeniden olabilir`)
  compare('required_features', id => `${featureNames[id]} zorunlu olacak`, id => `${featureNames[id]} zorunluluğu kaldırılacak`, id => id !== 'accessible' || before.accessible === after.accessible)
  return lines
}

/** The meeting time, priorities and access need a plan carries to the search; empty when it mentions none. */
export function carriedSettings({ mobility, accessible, time_window: window } = {}) {
  return [
    window && `Saat aralığı: ${windowLabel(window)}`,
    mobility && `Herkese adil yol süresi: ${levelName(mobility.fairness)}`,
    mobility && `Düşük karbon: ${levelName(mobility.carbon)}`,
    mobility?.avoid_crowds && 'Kalabalık saatlerden kaçınma: açık',
    typeof accessible === 'boolean' && `Basamaksız erişim: ${accessible ? 'gerekli' : 'gerekli değil'}`,
  ].filter(Boolean)
}

// ---- Reading a result

const RULED_OUT = /seferi bulunamadı|çıkma zamanı geçti|mekânları eledi|arasında kapalı|koşuluna uymadı|doğrulanmıyor|doğrulanamaz|girilmeli|türlere uymuyor/

/** The server sends one list; for an empty result, what ruled the places out is told apart from notes about the data. */
export function emptyReasons(warnings) {
  const reasons = warnings.filter(text => RULED_OUT.test(text))
  return reasons.length ? { reasons, notes: warnings.filter(text => !RULED_OUT.test(text)) } : { reasons: warnings, notes: [] }
}

/** Real share of every criterion: fairness and carbon take their part first, the profile shares the rest. */
export function effectiveWeights(weights, mobility) {
  const fairness = (mobility?.fairness || 0) / 100, carbon = (mobility?.carbon || 0) / 100
  const total = weights.rating + weights.cost + weights.proximity || 1, rest = (1 - fairness - carbon) / total
  return { rating: weights.rating * rest, cost: weights.cost * rest, proximity: weights.proximity * rest, fairness, carbon }
}

export function rideText(rides) {
  if (!Number.isInteger(rides)) return ''
  return rides === 0 ? 'yürüyerek' : rides === 1 ? 'aktarmasız' : `${rides - 1} aktarma`
}

/** One plain sentence instead of raw scores: what decided for this place, strongest reason first. */
export function friendlyReason(item, mobility) {
  const b = item.score_breakdown || {}
  const weights = effectiveWeights(item.criterion_weights || { rating: 1, cost: 1, proximity: 1 }, mobility)
  const priced = item.candidate.price_level != null || item.candidate.manual_cost != null
  // The scores compare the found places with each other; a large gap in minutes is never called fair.
  const uneven = item.fairness?.label === 'Dengesiz'
  const parts = [
    [weights.rating, b.rating_norm, 'mekân puanı yüksek', 'puanı fena değil'],
    [weights.cost, priced ? b.cost_norm : 0, 'fiyatı uygun', 'fiyatı makul'],
    [weights.proximity, b.proximity_norm, 'herkese yakın', 'çoğu kişiye yakın'],
    [weights.fairness, uneven ? 0 : b.fairness_score, 'yol süreleri adil', 'yol süreleri oldukça adil'],
    [weights.carbon, b.carbon_norm, 'grubun karbonu görece düşük', null],
  ].map(([weight, value, high, mid]) => ({ share: weight * (value || 0), text: value >= 0.75 ? high : value >= 0.5 ? mid : null }))
    .filter(part => part.share > 0 && part.text).sort((x, y) => y.share - x.share).slice(0, 3).map(part => part.text)
  const times = item.per_user.map(user => user.raw_duration_minutes), longest = Math.max(...times), shortest = Math.min(...times)
  const trips = longest - shortest <= 10 ? 'Yol süreleri birbirine yakın.' : `En uzun yol ${longest.toFixed(0)} dk, en kısa yol ${shortest.toFixed(0)} dk.`
  if (!parts.length) return `Seçtiğiniz tercihlere göre en dengeli seçenek. ${trips}`
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ve ${parts.at(-1)}` : parts[0]
  return `${joined.charAt(0).toLocaleUpperCase('tr')}${joined.slice(1)}. ${trips}`
}
