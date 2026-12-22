import { ApiError, type MobileApi } from './api';
import { assertCompleteMatrix, inputKey, normalizeWeights, validateParticipants } from './domain';
import type { Candidate, ParsedLocation, Preferences, RuntimeConfig, Scenario, SearchInput, TimeWindow } from './types';
import { validateConditions } from './conditions';
import { upcomingWindow } from './timeWindow';

export const WRONG_PLACES = 'Hatalı kişi konumlarını düzeltin.';
export type Progress = 'parse' | 'scenario' | 'candidates' | 'routes' | 'recommend';

export class SearchSession {
  scenario: Scenario | null = null;
  candidates: Candidate[] | null = null;
  routesReady = false;
  key = '';
  /** The time window the server compared last. */
  window: TimeWindow | null = null;
  private validated: { key: string; locations: ParsedLocation[] } | null = null;
  lastParsed: ParsedLocation[] = [];

  constructor(private api: MobileApi) {}

  async validate(input: SearchInput, max: number): Promise<ParsedLocation[]> {
    validateParticipants(input.participants, max);
    const key = inputKey(input);
    if (this.validated?.key === key) return this.validated.locations;
    const locations = await this.api.parse(input.participants);
    if (locations.length !== input.participants.length) throw new Error('Konumların tümü doğrulanamadı.');
    this.lastParsed = locations;
    if (locations.every(p => !p.error && p.lat !== null && p.lng !== null && Number.isFinite(p.lat) && Number.isFinite(p.lng))) this.validated = { key, locations };
    return locations;
  }

  /** Whether a new search can start now. Asked again before the results on screen are given up for it. */
  assertPossible(input: SearchInput, config: RuntimeConfig) {
    if (input.timeWindow) upcomingWindow(input.timeWindow, Date.now());
    const capacity = config.google_search_capacity?.resolved_coordinates?.[String(input.participants.length)];
    if (!config.google_available || capacity?.available === false) throw new Error(capacity?.reason || config.google_unavailable_reason || 'Mekân araması şu anda kullanılamıyor.');
  }

  async run(input: SearchInput, preferences: Preferences, config: RuntimeConfig, onProgress: (step: Progress) => void) {
    const key = inputKey(input);
    this.lastParsed = [];  // the marks of an earlier attempt say nothing about this one
    if (!input.city.trim()) throw new Error('Şehir adını girin.');
    validateParticipants(input.participants, config.max_participants);
    normalizeWeights(preferences.weights);
    validateConditions(preferences.conditions);
    if (!Number.isInteger(preferences.k) || preferences.k < 1 || preferences.k > config.max_k) throw new Error('Öneri sayısını kontrol edin.');
    if (preferences.conditions && (preferences.conditions.budget_limit || preferences.conditions.excluded_categories.length || preferences.conditions.required_features.length) && !config.capabilities?.conditions_v1) throw new Error('Sunucu kesin koşulları desteklemiyor; ücretli arama başlatılmadı.');
    if (this.scenario && (key !== this.key || (this.windowChanged(input) && !config.capabilities?.time_window_rerank_v1))) throw new Error('Kişiler, konumlar veya arama alanları değişti. Yeni arama için “Düzenle ve yeniden ara”ya basın.');
    if (!this.scenario) {
      if (input.timeWindow) input = { ...input, timeWindow: upcomingWindow(input.timeWindow, Date.now()) };
      this.assertPossible(input, config);
      onProgress('parse');
      const parsed = await this.validate(input, config.max_participants);
      if (parsed.some(p => p.error || p.lat === null || p.lng === null || !Number.isFinite(p.lat) || !Number.isFinite(p.lng))) throw new Error(WRONG_PLACES);
      onProgress('scenario');
      this.scenario = await this.api.create(input, parsed);
      this.key = key; this.window = input.timeWindow || null;
    }
    if (!this.candidates) {
      onProgress('candidates');
      this.candidates = await this.stored(this.api.candidates(this.scenario.id, config.max_candidates));
    }
    if (!this.candidates.length) {
      // Asking again would return the same empty list, so the fields are opened for a different search.
      await this.clear().catch(() => this.forget());
      throw new Error(`Bu konumlar arasında uygun mekân bulunamadı. ${input.accessible ? "Yalnızca Google'da basamaksız girişi doğrulanmış mekânlar arandı. Bu koşulu kapatabilir ya da başka" : 'Başka'} mekân türleri seçip yeniden arayabilirsiniz.`);
    }
    if (!this.routesReady) {
      onProgress('routes');
      let routes;
      try { routes = await this.stored(this.api.routes(this.scenario.id)); }
      catch (cause) {
        // No route for someone's chosen transport: retrying would bill the same pair again.
        if (cause instanceof ApiError && cause.status === 422) {
          await this.clear().catch(() => this.forget());
          throw new Error(`${cause.message} Bu arama silindi; ulaşım biçimini değiştirip yeniden arayabilirsiniz.`);
        }
        throw cause;
      }
      assertCompleteMatrix(this.scenario.users.map(u => u.id), this.candidates, routes);
      this.routesReady = true;
    }
    onProgress('recommend');
    return this.rank(input, preferences);
  }

  /** The server deletes a search after two hours although the session goes on; then only a new search helps. */
  private async stored<T>(call: Promise<T>): Promise<T> {
    const asked = this.scenario;
    try { return await call; }
    catch (cause) {
      if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
      if (this.scenario === asked) this.forget();  // not a newer search
      throw new Error('Bu aramanın verileri sunucudan silindi. Girdikleriniz duruyor; yeniden arayabilirsiniz.');
    }
  }

  windowChanged(input: SearchInput) { return JSON.stringify(input.timeWindow || null) !== JSON.stringify(this.window); }

  /** Ranks the places already found, without a paid search. The window is sent only when it changed: the server keeps the last one. */
  async rank(input: SearchInput, preferences: Preferences) {
    const scenario = this.scenario!;
    const window = input.timeWindow && this.windowChanged(input) ? upcomingWindow(input.timeWindow, Date.now()) : null;
    const result = await this.stored(this.api.recommend(scenario.id, input.participants, preferences, window));
    if (result.recommendations.some(r => !r.constraint_status.complete_route_matrix || r.candidate.provider !== 'google')) throw new Error('Eksik veya doğrulanmamış rota sonucu gösterilmedi.');
    if (this.scenario === scenario) this.window = input.timeWindow || null;
    return result;
  }

  async clear() {
    if (this.scenario) await this.api.deleteScenario(this.scenario.id);
    this.forget();
  }

  forget() { this.scenario = null; this.candidates = null; this.routesReady = false; this.key = ''; this.window = null; this.validated = null; }
}
