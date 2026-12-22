// The words and numbers that the results, the details and the research part share.
import { atTime } from './rooms.js'
import { rideText } from './meeting.js'

// Some durations arrive with one decimal, others with two: 25.49 and 25.5 are the same trip and must read the same.
export const minutes = value => `${Math.round(Number(Number(value).toFixed(1)))} dk`
export const kilos = value => `${value.toLocaleString('tr-TR', { maximumFractionDigits: 1 })} kg`
export const share = value => `%${Math.round((value || 0) * 100)}`
export const match = item => `%${Math.round(item.score * 100)}`

const priceLevels = ['Ücretsiz', 'Ucuz', 'Orta', 'Pahalı', 'Çok pahalı']
export function priceText({ manual_cost: cost, price_level: level }) {
  if (cost != null) return `${cost} TL/kişi (girilen)`
  if (level == null) return 'Fiyat bilinmiyor'
  return priceLevels[level] || `seviye ${level}/4`
}
export const ratingText = rating => rating > 0 ? `${rating.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} puan` : 'Puan bilinmiyor'

const costSources = {
  manual: 'Manuel maliyet',
  google_price_level: 'Google fiyat seviyesi',
  synthetic_price_level: 'Sentetik fiyat seviyesi',
  unknown: 'Bilinmiyor; nötr kabul edildi',
  none: 'Maliyet kullanılmadı',
}
export const costSourceLabel = source => costSources[source] || source || costSources.none

const focusSources = {
  none: 'Odak yakınlığı kullanılmadı',
  focus_location: 'Özel odak noktası',
  delta_weighted_participants: 'Delta ağırlıklı tüm kişiler',
  participant_delta: 'Kişi yakınlık ağırlıkları',
  focus_user: 'Seçili kişi',
  'focus_location+delta_weighted_participants': 'Özel odak noktası + delta ağırlıklı tüm kişiler',
  'focus_location+focus_user': 'Özel odak noktası + seçili kişi',
}
export const focusSourceLabel = source => focusSources[source] || source || focusSources.none

const focusModes = {
  participant_delta: 'Kişi yakınlık ağırlıkları',
  delta_weighted_participants: 'Delta ağırlıklı tüm kişiler',
  single_user: 'Tek kişiye yakın olsun',
  custom_location: 'Özel odak noktası',
  custom_location_and_delta: 'Odak noktası + delta',
  none: 'Yakınlık kullanma',
}
export const focusModeLabel = mode => focusModes[mode] || focusSourceLabel(mode)

const decisionModes = { criteria_delta: 'Kriter bazlı seçim', advanced_priority: 'Gelişmiş kullanıcı önceliği', report_lambda: 'Adalet-verim modu' }
export const decisionModeLabel = mode => decisionModes[mode] || mode || '-'

export const strength = value => value >= 0.75 ? 'güçlü' : value >= 0.5 ? 'iyi' : 'zayıf'

export function tripNote(user) {
  return [user.leave_at && `en geç ${atTime(user.leave_at)} çıkmalı`, rideText(user.rides), user.co2_kg > 0 && `${kilos(user.co2_kg)} CO₂`,
    user.delta_weight !== 1 && `ağırlık ${user.delta_weight.toLocaleString('tr-TR')}×`].filter(Boolean).join(' · ')
}
