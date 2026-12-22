export type CriterionWeights = { rating: number; cost: number; proximity: number };
export type UserConditions = {
  budget_limit: { amount: number; scope: 'per_person' | 'group'; currency: 'TRY' } | null;
  excluded_categories: Category[]; required_features: ('quiet' | 'accessible' | 'alcohol_free')[];
};
export type TravelMode = 'driving' | 'transit' | 'walking' | 'bicycling';
/** `seat` is the room member's own id (absent for typed people): two members can share a name.
 * `place` and `address` name a point that was picked instead of typed; `value` then holds its coordinates. */
export type Participant = { label: string; value: string; delta_weight: number; travel_mode?: TravelMode | ''; place?: string; address?: string; seat?: string };
export type ParsedLocation = Participant & { lat: number | null; lng: number | null; error: string | null };
export type Category = string;
export type TimeWindow = { date: string; start: string; end: string; step_minutes: number };
export type Mobility = { fairness: number; carbon: number; avoid_crowds: boolean };
export type SearchInput = { city: string; category: Category; categories?: Category[]; travelMode?: TravelMode; participants: Participant[]; accessible?: boolean; timeWindow?: TimeWindow | null };
export type Preferences = {
  weights: CriterionWeights;
  minRating: number | null;
  maxMinutes: number | null;
  k: number;
  conditions?: UserConditions;
  mobility?: Mobility;
};
export type RuntimeConfig = {
  capabilities?: { conditions_v1?: boolean; plan_context_v1?: boolean; group_invites_v1?: boolean; venue_types_v1?: boolean; travel_modes_v1?: boolean; place_search_v1?: boolean; rooms_v1?: boolean; mobility_v1?: boolean; accessibility_v1?: boolean; time_window_v1?: boolean;
    time_window_rerank_v1?: boolean; wishes_v1?: boolean; group_decision_v1?: boolean };
  transit_cities?: Record<string, { name: string; available: boolean; attribution: string }>;
  production: boolean;
  max_participants: number;
  max_candidates: number;
  max_k: number;
  session_ttl_seconds: number;
  google_available: boolean;
  google_unavailable_reason: string;
  google_search_capacity?: { resolved_coordinates?: Record<string, { available: boolean; reason: string }> };
};
export type Health = { status: string; ai_status: string; ai_provider: string; ai_model: string; ai_ready: boolean };
export type Scenario = {
  id: string; session_only: boolean; city: string; category: Category;
  users: Array<{ id: string; label: string; delta_weight: number }>;
};
export type Candidate = {
  id: string; place_id: string; name: string; address: string; rating: number;
  review_count: number; price_level: number | null; provider: string;
  attributions: Array<{ provider: string; providerUri?: string }>;
};
export type RouteMetric = {
  candidate_id: string; user_id: string; duration_seconds: number; distance_meters: number; provider: string;
};
export type TimeOption = { time: string; longest_minutes: number | null };
export type Recommendation = {
  rank: number; candidate: Candidate; score: number; t_avg_minutes: number; t_max_minutes: number;
  directions_url: string; cost_source: string;
  per_user: Array<{ user_id: string; label: string; raw_duration_minutes: number; distance_km: number; travel_mode?: string; co2_kg?: number;
    leave_at?: string | null; rides?: number | null }>;
  fairness?: { jain_index: number; spread_minutes: number; label: string } | null;
  carbon?: { group_co2_kg: number; car_baseline_kg: number; saved_vs_car_kg: number } | null;
  meeting_time?: string | null; crowd_level?: string | null; accessible_verified?: boolean;
  meeting_at?: string | null; time_reason?: string | null; time_options?: TimeOption[]; opening_hours?: string | null;
  constraint_status: { complete_route_matrix: boolean };
  score_breakdown: {
    rating_component: number; cost_component: number; proximity_component: number;
    rating_norm: number; cost_norm: number; proximity_norm: number;
    fairness_score?: number; carbon_norm?: number; mobility_fairness_component?: number; mobility_carbon_component?: number;
    proximity_contributions: Array<{ user_id: string; label: string; weight: number; distance_km: number }>;
  };
};
export type RecommendationResponse = {
  scenario: Scenario; valid_alternatives: number; recommendations: Recommendation[]; criterion_weights: CriterionWeights;
  conditions?: UserConditions; warnings?: string[];
};
export type Suggestion = {
  criterion_weights: CriterionWeights;
  participant_proximity_weights: Record<string, number>;
  min_rating: number | null; max_duration_minutes: number | null;
  explanation: string; warnings: string[]; source: string; model: string;
  conditions?: UserConditions; questions?: string[];
  mobility?: Mobility; accessible?: boolean; time_window?: TimeWindow | null; changed_fields?: string[];
};
export type FeedbackReason = 'incorrect_preferences' | 'unsafe_response' | 'other';
export type RoomChoice = { id: string; name: string; votes: number; provider: string; attributions: { provider: string; providerUri?: string }[];
  address?: string | null; meeting_time?: string | null; meeting_at?: string | null; directions_url?: string | null; opening_hours?: string | null; accessible_verified?: boolean | null };
export type Group = { seats: { id?:string|null; token?:string; ready:boolean; name?:string; travel_mode?:TravelMode|null; managed?:boolean }[]; choices: RoomChoice[]; expires_in:number;
  room?: boolean; name?: string; saved?: boolean; join?: string | null; capacity?: number; owner_key?: string;
  revision?: number; step_free?: boolean; decision?: string | null };
export type RoomPoint = { id?: string | null; lat: number; lng: number; label?: string; travel_mode?: TravelMode | null };
export type PlaceResult = { name: string; address: string; lat: number; lng: number };
