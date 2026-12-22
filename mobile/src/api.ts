import type { Candidate, FeedbackReason, Health, ParsedLocation, Participant, Preferences, RecommendationResponse, RouteMetric, RuntimeConfig, Scenario, SearchInput, Suggestion, TimeWindow } from './types';
import { normalizeWeights, participantWeights } from './domain';
import type { PlanBrief, PlanInterpretation, PlanResult } from './planner';
import { conditionLines, validateConditions } from './conditions';
import { CONSENT_VERSION } from './consent';
import type { UserConditions } from './types';
import type { Group, PlaceResult, RoomPoint, TravelMode } from './types';

const RENEW_BEFORE_MS = 30 * 60_000;
export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function createApi(baseUrl: string, send: typeof fetch = fetch, now = Date.now, allowLocalHttp = false) {
  const base = new URL(baseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(allowLocalHttp && local && base.protocol === 'http:')) || base.username || base.password || base.search || base.hash) throw new Error('API adresi güvenli bir HTTPS adresi olmalı.');
  const root = baseUrl.replace(/\/$/, '');
  let token = '';
  let expiresAt = 0;
  let opening: Promise<void> | null = null;
  let fixed = false;  // the server refused to renew this token
  let supportsConditions = false, supportsRerank = false, supportsWishes = false;
  function ensureContext() {
    if (!supportsConditions) throw new ApiError('Sunucu bağlamı koruyan yorumlamayı henüz desteklemiyor. Manuel kontroller kullanılabilir.', 409);
  }
  function ensureConditions(value?: UserConditions) {
    validateConditions(value);
    if (conditionLines(value).length && !supportsConditions) throw new ApiError('Sunucu kesin koşulları henüz desteklemiyor. Koşullar korunarak işlem durduruldu.', 409);
  }

  async function raw<T>(path: string, method: string, body?: unknown, authenticated = true): Promise<T> {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), ['/preferences/interpret', '/plans/interpret'].includes(path) ? 145_000 : 120_000);
    try {
      const response = await send(`${root}${path}`, {
        method, signal: abort.signal, credentials: 'omit', redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 204) return undefined as T;
      const json = response.headers.get('content-type')?.includes('application/json');
      const value = json ? await response.json() : null;
      if (!response.ok) {
        if (response.status === 401) { token = ''; expiresAt = 0; }
        const detail = typeof value?.detail === 'string' ? value.detail : null;
        throw new ApiError(detail || (response.status === 422 ? 'Girdiğiniz bilgileri kontrol edin.' : path === '/mobile/session' && response.status === 404 ? 'Sunucuda mobil bağlantı henüz etkin değil.' : 'İşlem tamamlanamadı. Biraz sonra yeniden deneyin.'), response.status);
      }
      if (!json) throw new ApiError('Sunucudan geçerli bir yanıt alınamadı.', response.status);
      return value as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(abort.signal.aborted ? 'İşlem zaman aşımına uğradı. Otomatik olarak tekrar gönderilmedi.' : 'Sunucuya ulaşılamıyor. İnternet bağlantınızı kontrol edin.', 0);
    } finally { clearTimeout(timeout); }
  }

  async function connect() {
    if (token) {
      if (now() < expiresAt) return;
      token = ''; expiresAt = 0;
      // The controller must clear the previous scenario before opening another identity.
      throw new ApiError('Mobil oturumun süresi doldu. Bağlantıyı yenileyip yeni bir buluşma oluşturun.', 401);
    }
    await open(false);
  }
  function open(renewing: boolean) {
    const before = token;
    opening ??= (async () => {
      const result = await raw<{ access_token: string; expires_in: number; token_type: string }>('/mobile/session', 'POST', {}, renewing);
      if (!result.access_token || result.token_type !== 'Bearer' || !Number.isFinite(result.expires_in) || result.expires_in <= 0 || result.expires_in > 7200) throw new ApiError('Mobil oturum doğrulanamadı.', 0);
      if (token !== before) return;  // forgotten meanwhile
      token = result.access_token;
      expiresAt = now() + result.expires_in * 1000;
      if (!renewing) fixed = false;
    })().finally(() => { opening = null; });
    return opening;
  }
  /** A fresh token for the same session shortly before the old one ends, so that an open room is not lost while the app is in use. */
  async function renew() {
    if (!token || fixed || opening || now() >= expiresAt || expiresAt - now() > RENEW_BEFORE_MS) return;
    try { await open(true); }
    catch (cause) { if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && ![401, 429].includes(cause.status)) fixed = true; }
  }

  async function request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    if (!token || now() >= expiresAt) throw new ApiError('Oturumun süresi doldu. Yeni bir buluşma oluşturun.', 401);
    return raw<T>(path, method, body);
  }

  return {
    group: () => request<Group|null>('/groups/mine'),
    closeGroup: () => request<void>('/groups/mine', undefined, 'DELETE'),
    groupLocations: () => request<RoomPoint[]>('/groups/locations', {}),
    createRoom: (name:string) => request<Group>('/groups', {room:true, name}),
    saveRoom: (name:string) => request<Group>('/groups/save', {name}),
    renameRoom: (name:string) => request<Group>('/groups/rename', {name}),
    openRoom: (key:string) => request<Group>('/groups/open', {key}),
    forgetRoom: (key:string) => request<void>('/groups/forget', {key}),
    removeMember: (seat:number, id?:string|null) => request<Group>('/groups/remove', {seat, id: id || null}),
    addMember: (name:string, travel_mode?:TravelMode|'') => request<Group>('/groups/add', {name, travel_mode: travel_mode || null}),
    placeMember: (seat:number, id:string|null|undefined, location:{lat:number; lng:number}|null, travel_mode?:TravelMode|null) => request<Group>('/groups/place', {seat, id: id || null, location, travel_mode: travel_mode || null}),
    searchPlaces: (query:string) => request<PlaceResult[]>('/locations/search', {query: query.trim()}),
    groupBallot: (scenario_id:string, candidates:string[]) => request<Group>('/groups/ballot',{scenario_id,candidates}),
    /** Announces the decision; without a vote the scenario is needed too, null takes the announcement back. */
    decide: (candidate_id:string|null, scenario_id?:string) => request<Group>('/groups/decide', {candidate_id, ...(scenario_id ? {scenario_id} : {})}),
    connect, renew,
    expiresAt: () => expiresAt,
    forget: () => { token = ''; expiresAt = 0; },
    runtime: async () => { const value = await request<RuntimeConfig>('/runtime-config'); const has = value.capabilities; supportsConditions = has?.conditions_v1 === true; supportsRerank = has?.time_window_rerank_v1 === true; supportsWishes = has?.wishes_v1 === true; return value; },
    health: () => request<Health>('/health'),
    interpretPlan: (text: string, current: PlanBrief, context: { offered_plan_ids?: string[]; selected_plan_id?: string | null } = {}) => { ensureContext(); return request<PlanInterpretation>('/plans/interpret', { text, current, ...context }); },
    recommendPlans: (brief: PlanBrief) => { ensureConditions(brief.conditions); return request<PlanResult>('/plans/recommend', brief); },
    parse: (participants: Participant[]) => request<ParsedLocation[]>('/locations/parse', { items: participants.map(({ label, value, delta_weight }) => ({ label, value, delta_weight })) }),
    create: (input: SearchInput, parsed: ParsedLocation[]) => request<Scenario>('/scenarios', {
      city: input.city.trim(), category: (input.categories?.length ? input.categories : [input.category])[0], categories: input.categories?.length ? input.categories : [input.category],
      group_size: input.participants.length,
      input_mode: 'link', session_only: true, travel_mode: input.travelMode || 'driving', radius_m: 2500,
      accessible: Boolean(input.accessible), time_window: input.timeWindow || null,
      participant_locations: parsed.map((p, i) => ({ label: input.participants[i]!.label.trim(), value: `${p.lat},${p.lng}`, delta_weight: input.participants[i]!.delta_weight, travel_mode: input.participants[i]!.travel_mode || null })),
    }),
    candidates: (id: string, maximum: number) => request<Candidate[]>('/candidates/search', { scenario_id: id, max_results: maximum }),
    routes: (id: string) => request<RouteMetric[]>('/routes/matrix', { scenario_id: id, provider: 'auto' }),
    recommend: (id: string, participants: Participant[], preferences: Preferences, timeWindow?: TimeWindow | null) => { ensureConditions(preferences.conditions); return request<RecommendationResponse>('/recommendations', {
      scenario_id: id, scoring_mode: 'criteria_delta', k: preferences.k, notice: CONSENT_VERSION,
      criterion_weights: normalizeWeights(preferences.weights), participant_proximity_weights: participantWeights(participants),
      min_rating: preferences.minRating, max_duration_minutes: preferences.maxMinutes, use_adjusted_durations: false,
      conditions: preferences.conditions, mobility: preferences.mobility || { fairness: 0, carbon: 0, avoid_crowds: false },
      ...(timeWindow && supportsRerank ? { time_window: timeWindow } : {}),
    }); },
    interpret: (text: string, participants: Participant[], preferences: Preferences, search: { accessible?: boolean; timeWindow?: TimeWindow | null } = {}) => { ensureContext(); return request<Suggestion>('/preferences/interpret', {
      text: text.trim(), participants: participants.map((p, i) => ({ id: `user-${i + 1}`, label: p.label, delta_weight: p.delta_weight })),
      criterion_weights: preferences.weights, min_rating: preferences.minRating, max_duration_minutes: preferences.maxMinutes,
      conditions: preferences.conditions,
      ...(supportsWishes ? { mobility: preferences.mobility, accessible: Boolean(search.accessible), time_window: search.timeWindow || null } : {}),
    }); },
    report: (reason: FeedbackReason, weights: Suggestion['criterion_weights']) => request<{ id: string }>('/mobile/feedback', { reason, criterion_weights: normalizeWeights(weights) }),
    deleteScenario: (id: string) => request<void>(`/scenarios/${encodeURIComponent(id)}`, undefined, 'DELETE'),
  };
}
export type MobileApi = ReturnType<typeof createApi>;
