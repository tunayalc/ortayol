import { CONSENT_VERSION } from './consent.js'

const API_BASE = import.meta.env.VITE_API_BASE || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : '/api')
const USE_VERCEL_GATEWAY = import.meta.env.VITE_VERCEL_GATEWAY === '1'
let csrfToken = ''
let capabilities = {}

function ensureConditions(value) {
  if (value && (value.budget_limit || value.excluded_categories?.length || value.required_features?.length) && !capabilities.conditions_v1) {
    throw new Error('Bu sunucu kesin koşulları desteklemiyor. Koşullarınız korunarak işlem durduruldu.')
  }
}

function ensureContext() {
  if (!capabilities.conditions_v1 || !capabilities.plan_context_v1) throw new Error('Sunucu bağlamı koruyan yorumlama sürümünü henüz desteklemiyor. Manuel kontroller kullanılabilir.')
}

const OFFLINE = 'Bağlantı kurulamadı. İnternetinizi kontrol edip yeniden deneyin.'
const UNREACHABLE = 'Sunucuya şu anda ulaşılamıyor. Biraz sonra yeniden deneyin.'
// Names of request fields as the page calls them; anything else gets the general sentence.
const FIELDS = {
  time_window: 'saat aralığı', group_size: 'kişi sayısı', size: 'kişi sayısı', participant_locations: 'kişi konumları', items: 'kişi konumları',
  location: 'başlangıç noktası', city: 'şehir', category: 'mekân türü', categories: 'mekân türü', radius_m: 'arama yarıçapı', k: 'öneri sayısı',
  max_duration_minutes: 'en fazla süre', min_rating: 'en düşük puan', conditions: 'koşullar', mobility: 'öncelikler', criterion_weights: 'ağırlıklar',
  participant_proximity_weights: 'kişi ağırlıkları', manual_candidate_costs: 'kişi başı tutar', travel_mode: 'ulaşım', name: 'ad', text: 'yazdığınız metin', query: 'aranan yer',
}

function failure(message, status) {
  const error = new Error(message)
  error.status = status
  return error
}

function validationMessage(items) {
  const names = [...new Set(items.map(item => FIELDS[item?.loc?.[1]]).filter(Boolean))]
  return names.length ? `Şu bilgi eksik veya izin verilen sınırların dışında: ${names.join(', ')}. Düzeltip yeniden deneyin.`
    : 'Girilen bilgilerden biri eksik veya geçersiz. Kontrol edip yeniden deneyin.'
}

function errorMessage(status, detail) {
  if (typeof detail === 'string' && detail) return detail.replace(/^'(.*)'$/s, '$1')  // Python quotes a missing key's message
  if (Array.isArray(detail)) return validationMessage(detail)
  if (status === 413) return 'Gönderilen bilgi çok uzun. Kısaltıp yeniden deneyin.'
  if (status === 429) return 'Kısa sürede çok fazla istek gönderildi. Biraz bekleyip yeniden deneyin.'
  return status >= 500 ? UNREACHABLE : 'İşlem tamamlanamadı. Sayfayı yenileyip yeniden deneyin.'
}

async function request(path, options = {}) {
  const url = USE_VERCEL_GATEWAY ? `/api/ortayol-gateway?path=${encodeURIComponent(path)}` : `${API_BASE}${path}`
  let response, text
  try {
    response = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-ORTAYOL-CSRF': csrfToken } : {}),
        ...(options.headers || {}),
      },
    })
    text = response.status === 204 ? '' : await response.text()
  } catch { throw failure(OFFLINE, 0) }  // status 0: no answer arrived

  // A proxy's HTML page or a cut answer must not reach the screen or be taken for data.
  let payload = null, readable = true
  if (text) try { payload = JSON.parse(text) } catch { readable = false }
  if (!response.ok) throw failure(errorMessage(response.status, payload?.detail), response.status)
  if (!readable) throw failure(UNREACHABLE, response.status)
  return payload
}

// Whether the connected server has a feature; a control that needs a missing one stays hidden.
export function supports(name) { return Boolean(capabilities[name]) }

export const api = {
  group: () => request('/groups/mine'),
  createGroup: size => request('/groups', { method: 'POST', body: JSON.stringify({size}) }),
  closeGroup: () => request('/groups/mine', { method: 'DELETE' }),
  groupLocations: () => request('/groups/locations', { method: 'POST' }),
  groupBallot: (scenario_id, candidates) => request('/groups/ballot', {method:'POST', body:JSON.stringify({scenario_id,candidates})}),
  // Without scenario_id the choice must be in the open vote; null takes the announcement back.
  decide: (candidate_id, scenario_id) => request('/groups/decide', { method: 'POST', body: JSON.stringify({ candidate_id, ...(scenario_id ? { scenario_id } : {}) }) }),
  // body: { token, action, location?, name?, travel_mode?, step_free?, candidate_id? }
  guest: body => request('/groups/guest', { method: 'POST', body: JSON.stringify(body) }),
  createRoom: name => request('/groups', { method: 'POST', body: JSON.stringify({ room: true, name }) }),
  saveRoom: name => request('/groups/save', { method: 'POST', body: JSON.stringify({ name }) }),
  renameRoom: name => request('/groups/rename', { method: 'POST', body: JSON.stringify({ name }) }),
  openRoom: key => request('/groups/open', { method: 'POST', body: JSON.stringify({ key }) }),
  forgetRoom: key => request('/groups/forget', { method: 'POST', body: JSON.stringify({ key }) }),
  removeMember: (seat, id) => request('/groups/remove', { method: 'POST', body: JSON.stringify({ seat, id }) }),
  addMember: (name, travel_mode) => request('/groups/add', { method: 'POST', body: JSON.stringify({ name, travel_mode: travel_mode || null }) }),
  placeMember: (seat, id, location, travel_mode) => request('/groups/place', { method: 'POST', body: JSON.stringify({ seat, id, location, travel_mode: travel_mode || null }) }),
  joinRoom: (join, name) => request('/groups/join', { method: 'POST', body: JSON.stringify({ join, name }) }),
  searchPlaces: query => request('/locations/search', { method: 'POST', body: JSON.stringify({ query }) }),
  runtimeConfig: async () => {
    const config = await request('/runtime-config')
    csrfToken = config.csrf_token || ''
    capabilities = config.capabilities || {}
    return config
  },
  // Already gone is the wanted outcome, not a failure.
  deleteScenario: (id) => request(`/scenarios/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(error => { if (error.status !== 404) throw error; return null }),
  health: () => request('/health'),
  interpretPlan: (body) => {
    ensureContext()
    // Naming the three settings, even as null, tells the server that this page can apply them; a server without wishes_v1 refuses the names.
    const current = supports('wishes_v1') ? { mobility: null, accessible: null, time_window: null, ...body.current } : body.current
    return request('/plans/interpret', { method: 'POST', body: JSON.stringify({ ...body, current }) })
  },
  recommendPlans: (body) => { ensureConditions(body.conditions); return request('/plans/recommend', { method: 'POST', body: JSON.stringify(body) }) },
  parseLocations: (body) =>
    request('/locations/parse', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  interpretPreferences: (body) => {
    ensureContext()
    return request('/preferences/interpret', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  cityDemand: (days = 30) => request(`/city/demand?days=${Number(days)}`),
  cityAccess: city => request(`/city/access?city=${encodeURIComponent(city)}`),
  createScenario: (body) =>
    request('/scenarios', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  searchCandidates: (body) =>
    request('/candidates/search', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  buildRoutes: (body) =>
    request('/routes/matrix', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  recommend: (body) => {
    ensureConditions(body.conditions)
    // The search page opens only after this version of the notice is accepted; the city panel counts nobody else.
    return request('/recommendations', {
      method: 'POST',
      body: JSON.stringify({ notice: CONSENT_VERSION, ...body }),
    })
  },
  runExperiment: (body) => {
    ensureConditions(body.conditions)
    return request('/experiments/run', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
}
