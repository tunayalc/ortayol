from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel as PydanticModel, ConfigDict, Field, field_validator, model_validator


class UserMessage(ValueError):
    """A validation error whose Turkish text is written for the user and repeats none of the input."""


class BaseModel(PydanticModel):
    model_config = ConfigDict(allow_inf_nan=False)


TRAVEL_MODES = {"driving", "walking", "transit", "bicycling"}


def _check_mode(value: Optional[str]) -> Optional[str]:
    """None means "use the group's default mode"."""
    if value is None or value == "":
        return None
    normalized = value.lower().strip()
    if normalized not in TRAVEL_MODES:
        raise ValueError(f"travel_mode must be one of {sorted(TRAVEL_MODES)}")
    return normalized


class MoneyLimit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    amount: float = Field(gt=0, le=10_000_000)
    scope: Literal["per_person", "group"]
    currency: Literal["TRY"] = "TRY"


class UserConditions(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    budget_limit: MoneyLimit | None = None
    excluded_categories: list[str] = Field(default_factory=list, max_length=64)
    required_features: list[Literal["quiet", "accessible", "alcohol_free"]] = Field(default_factory=list, max_length=3)


    @field_validator("excluded_categories")
    @classmethod
    def known_excluded_categories(cls, value: list[str]) -> list[str]:
        from .services.places_catalog import CATALOG

        unknown = [item for item in value if item not in CATALOG]
        if unknown:
            raise ValueError("Bilinmeyen mekân türü: " + ", ".join(unknown))
        return list(dict.fromkeys(value))


class Coordinate(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class SyntheticUser(BaseModel):
    id: str = Field(max_length=80)
    label: str = Field(min_length=1, max_length=80)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    source: str = "synthetic"
    location_input_type: str = "synthetic"
    delta_weight: float = Field(default=1.0, ge=0.5, le=2.0)
    travel_mode: Optional[str] = None

    @field_validator("travel_mode")
    @classmethod
    def validate_user_mode(cls, value: Optional[str]) -> Optional[str]:
        return _check_mode(value)


class ParticipantLocationInput(BaseModel):
    label: str = Field(max_length=80)
    value: str = Field(max_length=2048)
    delta_weight: float = Field(default=1.0, ge=0.5, le=2.0)
    travel_mode: Optional[str] = None

    @field_validator("travel_mode")
    @classmethod
    def validate_participant_mode(cls, value: Optional[str]) -> Optional[str]:
        return _check_mode(value)


class ParsedLocation(BaseModel):
    label: str
    lat: Optional[float] = None
    lng: Optional[float] = None
    source: str
    location_input_type: str
    delta_weight: float = Field(default=1.0, ge=0.5, le=2.0)
    error: Optional[str] = None


class LocationParseRequest(BaseModel):
    items: list[ParticipantLocationInput] = Field(default_factory=list, min_length=1, max_length=12)


class ScenarioCreate(BaseModel):
    city: str = Field(default="Ankara", min_length=1, max_length=80)
    category: str = Field(default="cafe", min_length=1, max_length=80)
    categories: Optional[list[str]] = Field(default=None, min_length=1, max_length=5)
    group_size: int = Field(default=5, ge=2, le=12)
    travel_mode: str = "driving"
    radius_m: int = Field(default=2500, ge=500, le=15000)
    seed: int = Field(default=42, ge=0)
    users: Optional[list[SyntheticUser]] = Field(default=None, min_length=2, max_length=12)
    synthetic_fixture: bool = False
    input_mode: str = "synthetic"
    session_only: bool = False
    participant_locations: Optional[list[ParticipantLocationInput]] = Field(default=None, min_length=2, max_length=12)
    # Someone in the group needs step-free access: venues with a verified wheelchair entrance only,
    # transit routes that minimise walking.
    accessible: bool = False
    time_window: Optional["TimeWindow"] = None

    @field_validator("travel_mode")
    @classmethod
    def validate_mode(cls, value: str) -> str:
        allowed = {"driving", "walking", "transit", "bicycling"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"travel_mode must be one of {sorted(allowed)}")
        return normalized

    @field_validator("input_mode")
    @classmethod
    def validate_input_mode(cls, value: str) -> str:
        allowed = {"synthetic", "link"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"input_mode must be one of {sorted(allowed)}")
        return normalized


class Scenario(BaseModel):
    id: str
    city: str
    category: str
    categories: list[str] = Field(default_factory=list)
    group_size: int
    travel_mode: str
    radius_m: int
    seed: int
    users: list[SyntheticUser]
    session_only: bool = False
    accessible: bool = False
    time_window: Optional["TimeWindow"] = None
    input_mode: str = "synthetic"


class CandidateSearchRequest(BaseModel):
    scenario_id: str
    max_results: int = Field(default=12, ge=3, le=30)
    radius_m: Optional[int] = Field(default=None, ge=500, le=15000)


class AccessibilityInfo(BaseModel):
    """Google Places accessibility attributes; None means Google has no information."""
    wheelchair_entrance: Optional[bool] = None
    wheelchair_restroom: Optional[bool] = None
    wheelchair_seating: Optional[bool] = None
    wheelchair_parking: Optional[bool] = None


class TimeWindow(BaseModel):
    """When the group could meet: one local date, a start and end time and a step between options."""
    model_config = ConfigDict(extra="forbid")
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    step_minutes: int = Field(default=30, ge=15, le=120)

    @model_validator(mode="after")
    def ordered(self):
        from datetime import date as _date
        try:
            _date.fromisoformat(self.date)
        except ValueError:
            raise UserMessage("Buluşma günü geçerli bir tarih olmalı.") from None
        if self.minutes(self.end) <= self.minutes(self.start):
            raise UserMessage("Bitiş saati başlangıçtan sonra olmalı. Gece yarısını geçen aralıklar için 23:59'a kadar seçin.")
        if (self.minutes(self.end) - self.minutes(self.start)) / self.step_minutes > 17:
            raise UserMessage("En fazla 18 saat seçeneği denenebilir; aralığı daraltın veya adımı büyütün.")
        return self

    @staticmethod
    def minutes(value: str) -> int:
        hours, minutes = value.split(":")
        return int(hours) * 60 + int(minutes)

    def slots(self) -> list[str]:
        out, current = [], self.minutes(self.start)
        while current <= self.minutes(self.end):
            out.append(f"{current // 60:02d}:{current % 60:02d}")
            current += self.step_minutes
        return out


class MobilityPreferences(BaseModel):
    """Extra priorities on top of rating/cost/proximity, 0–100 each."""
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    fairness: float = Field(default=0, ge=0, le=100)
    carbon: float = Field(default=0, ge=0, le=100)
    avoid_crowds: bool = False

    @model_validator(mode="after")
    def bounded(self):
        if self.fairness + self.carbon > 80:
            raise UserMessage("Adalet ve düşük karbon öncelikleri toplamı en fazla 80 olabilir.")
        return self


class OpeningPeriod(BaseModel):
    """One opening of the week in minutes since Monday 00:00; ``closes`` can pass the end of the week."""
    opens: int
    closes: int


class PlaceCandidate(BaseModel):
    id: str
    scenario_id: str
    place_id: str
    name: str
    address: str
    category: str
    rating: float
    review_count: int
    lat: float
    lng: float
    provider: str
    price_level: Optional[int] = Field(default=None, ge=0, le=4)
    manual_cost: Optional[float] = Field(default=None, ge=0)
    attributions: list[dict[str, str]] = Field(default_factory=list)
    accessibility: Optional["AccessibilityInfo"] = None
    opening: Optional[list[OpeningPeriod]] = None  # regular week; None when unknown


class RouteMatrixRequest(BaseModel):
    scenario_id: str
    provider: str = "auto"

    @field_validator("provider")
    @classmethod
    def validate_provider(cls, value: str) -> str:
        allowed = {"auto", "google", "osrm", "synthetic"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"provider must be one of {sorted(allowed)}")
        return normalized


class RouteMetric(BaseModel):
    id: str
    scenario_id: str
    user_id: str
    candidate_id: str
    duration_seconds: float
    distance_meters: float
    provider: str


class PriorityWeights(BaseModel):
    report: float = Field(default=70, ge=0)
    quality: float = Field(default=10, ge=0)
    cost: float = Field(default=10, ge=0)
    focus: float = Field(default=10, ge=0)


class CriterionWeights(BaseModel):
    rating: float = Field(default=34, ge=0)
    cost: float = Field(default=33, ge=0)
    proximity: float = Field(default=33, ge=0)


class PreferenceParticipant(BaseModel):
    id: str = Field(pattern=r"^user-[1-9][0-9]?$", max_length=40)
    label: str = Field(min_length=1, max_length=80)
    delta_weight: float = Field(default=1.0, ge=0.5, le=2.0)


class PreferenceInterpretRequest(BaseModel):
    text: str = Field(min_length=5, max_length=500)
    participants: list[PreferenceParticipant] = Field(min_length=2, max_length=12)
    criterion_weights: CriterionWeights = Field(default_factory=CriterionWeights)
    min_rating: Optional[float] = Field(default=None, ge=0, le=5)
    max_duration_minutes: Optional[float] = Field(default=None, ge=1)
    conditions: UserConditions = Field(default_factory=UserConditions)
    mobility: MobilityPreferences = Field(default_factory=MobilityPreferences)
    accessible: bool = False
    time_window: Optional[TimeWindow] = None
    context_mode: Literal["continue", "new"] = "continue"
    context_revision: str = Field(default="", max_length=80)


class PreferenceSuggestion(BaseModel):
    criterion_weights: CriterionWeights
    participant_proximity_weights: dict[str, float]
    min_rating: Optional[float] = Field(default=None, ge=0, le=5)
    max_duration_minutes: Optional[float] = Field(default=None, ge=1)
    explanation: str
    warnings: list[str] = Field(default_factory=list)
    source: str = "ollama"
    model: str = ""
    conditions: UserConditions = Field(default_factory=UserConditions)
    # Search settings read from the text by rule; unchanged ones repeat the request.
    mobility: MobilityPreferences = Field(default_factory=MobilityPreferences)
    accessible: bool = False
    time_window: Optional[TimeWindow] = None
    questions: list[str] = Field(default_factory=list)
    context_revision: str = ""
    changed_fields: list[str] = Field(default_factory=list)
    preserved_fields: list[str] = Field(default_factory=list)
    intent_type: Literal["preferences", "new_preferences"] = "preferences"


class RecommendationRequest(BaseModel):
    scenario_id: str
    scoring_mode: str = "criteria_delta"
    lambda_value: Optional[float] = Field(default=None, ge=0, le=1)
    k: int = Field(default=5, ge=1, le=20)
    max_duration_minutes: Optional[float] = Field(default=None, ge=1)
    min_rating: Optional[float] = Field(default=None, ge=0, le=5)
    category: Optional[str] = None
    categories: Optional[list[str]] = Field(default=None, max_length=5)
    priority_profile: str = "balanced"
    fairness_weight: Optional[float] = Field(default=None, ge=0)
    efficiency_weight: Optional[float] = Field(default=None, ge=0)
    quality_weight: Optional[float] = Field(default=None, ge=0)
    advanced_preferences_enabled: bool = False
    advanced_priority_enabled: bool = False
    priority_weights: PriorityWeights = Field(default_factory=PriorityWeights)
    criterion_weights: CriterionWeights = Field(default_factory=CriterionWeights)
    participant_proximity_weights: dict[str, float] = Field(default_factory=dict)
    manual_candidate_costs: dict[str, float] = Field(default_factory=dict)
    focus_location: Optional[Coordinate] = None
    focus_user_id: Optional[str] = None
    focus_mode: Optional[str] = None
    use_adjusted_durations: bool = False
    conditions: UserConditions = Field(default_factory=UserConditions)
    mobility: MobilityPreferences = Field(default_factory=MobilityPreferences)
    notice: Optional[str] = Field(default=None, max_length=20)  # version of the data-processing notice the user accepted
    # Another meeting-time window for the same venues: compared from the timetable, without a new paid search.
    time_window: Optional[TimeWindow] = None

    @field_validator("priority_profile")
    @classmethod
    def validate_priority_profile(cls, value: str) -> str:
        allowed = {"balanced", "fairness", "efficiency", "quality"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"priority_profile must be one of {sorted(allowed)}")
        return normalized

    @field_validator("scoring_mode")
    @classmethod
    def validate_scoring_mode(cls, value: str) -> str:
        allowed = {"criteria_delta", "report_lambda", "advanced_priority"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"scoring_mode must be one of {sorted(allowed)}")
        return normalized

    @field_validator("focus_mode")
    @classmethod
    def validate_focus_mode(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return value
        allowed = {
            "none",
            "delta_weighted_participants",
            "single_user",
            "custom_location",
            "custom_location_and_delta",
        }
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"focus_mode must be one of {sorted(allowed)}")
        return normalized


class PerUserDuration(BaseModel):
    user_id: str
    label: str
    duration_minutes: float
    distance_km: float
    raw_duration_minutes: float
    adjusted_duration_minutes: float
    delta_weight: float
    travel_mode: str = ""
    co2_kg: float = 0.0
    leave_at: Optional[str] = None  # latest departure (HH:MM) that still makes the meeting time
    rides: Optional[int] = None  # vehicles boarded in a timetable trip; 0 when walking is quicker


class EffectiveWeights(BaseModel):
    fairness: float
    efficiency: float
    quality: float


class ProximityContribution(BaseModel):
    user_id: str
    label: str
    weight: float
    closeness_norm: float
    component: float
    distance_km: float


class ScoreBreakdown(BaseModel):
    fairness_component: float
    efficiency_component: float
    quality_component: float
    rating_component: float = 0.0
    report_component: float = 0.0
    cost_component: float = 0.0
    focus_component: float = 0.0
    proximity_component: float = 0.0
    fairness_norm: float
    efficiency_norm: float
    quality_norm: float
    report_score: float = 0.0
    cost_norm: float = 0.5
    focus_norm: float = 0.5
    proximity_norm: float = 0.5
    rating_norm: float
    review_norm: float
    category_match: float
    proximity_contributions: list[ProximityContribution] = Field(default_factory=list)
    fairness_score: float = 0.0
    carbon_norm: float = 0.0
    crowd_norm: float = 1.0
    mobility_fairness_component: float = 0.0
    mobility_carbon_component: float = 0.0


class TimeOption(BaseModel):
    """How one possible meeting time would work at this venue; None: someone cannot arrive by then."""
    time: str
    longest_minutes: Optional[float] = None


class FairnessInfo(BaseModel):
    jain_index: float
    spread_minutes: float
    label: str


class CarbonInfo(BaseModel):
    group_co2_kg: float
    car_baseline_kg: float
    saved_vs_car_kg: float


class ConstraintStatus(BaseModel):
    category_match: bool
    min_rating_passed: bool
    max_duration_passed: bool
    complete_route_matrix: bool


class Recommendation(BaseModel):
    rank: int
    candidate: PlaceCandidate
    score: float
    fairness_norm: float
    efficiency_norm: float
    quality_score: float
    t_avg_minutes: float
    t_sum_minutes: float
    t_max_minutes: float
    variance_minutes: float
    per_user: list[PerUserDuration]
    explanation: str
    directions_url: str
    directions_note: str
    effective_weights: EffectiveWeights
    preference_source: str
    priority_profile: str
    score_breakdown: ScoreBreakdown
    constraint_status: ConstraintStatus
    decision_mode: str = "report_lambda"
    priority_weights: PriorityWeights = Field(default_factory=PriorityWeights)
    criterion_weights: CriterionWeights = Field(default_factory=CriterionWeights)
    cost_source: str = "none"
    focus_source: str = "none"
    focus_mode: str = "none"
    fairness: Optional[FairnessInfo] = None
    carbon: Optional[CarbonInfo] = None
    meeting_time: Optional[str] = None
    meeting_at: Optional[str] = None  # the same time as local ISO text, for calendars
    time_reason: Optional[str] = None  # why this meeting time, in one sentence
    time_options: list[TimeOption] = Field(default_factory=list)
    opening_hours: Optional[str] = None  # that day's regular hours, or that they are unknown
    crowd_level: Optional[str] = None
    accessible_verified: bool = False


class RecommendationResponse(BaseModel):
    run_id: str
    scenario: Scenario
    lambda_value: Optional[float]
    effective_weights: EffectiveWeights
    preference_source: str
    priority_profile: str
    valid_alternatives: int
    recommendations: list[Recommendation]
    decision_mode: str = "report_lambda"
    priority_weights: PriorityWeights = Field(default_factory=PriorityWeights)
    criterion_weights: CriterionWeights = Field(default_factory=CriterionWeights)
    focus_mode: str = "none"
    conditions: UserConditions = Field(default_factory=UserConditions)
    warnings: list[str] = Field(default_factory=list)


class ExperimentRequest(BaseModel):
    scenario_id: str
    conditions: UserConditions = Field(default_factory=UserConditions)
    min_rating: Optional[float] = Field(default=None, ge=0, le=5)
    max_duration_minutes: Optional[float] = Field(default=None, ge=1)
    category: Optional[str] = None
    scoring_mode: str = "criteria_delta"
    lambda_value: Optional[float] = Field(default=None, ge=0, le=1)
    k: int = Field(default=5, ge=1, le=20)
    priority_profile: str = "balanced"
    fairness_weight: Optional[float] = Field(default=None, ge=0)
    efficiency_weight: Optional[float] = Field(default=None, ge=0)
    quality_weight: Optional[float] = Field(default=None, ge=0)
    advanced_preferences_enabled: bool = False
    random_repeats: int = Field(default=30, ge=5, le=200)
    advanced_priority_enabled: bool = False
    priority_weights: PriorityWeights = Field(default_factory=PriorityWeights)
    criterion_weights: CriterionWeights = Field(default_factory=CriterionWeights)
    participant_proximity_weights: dict[str, float] = Field(default_factory=dict)
    manual_candidate_costs: dict[str, float] = Field(default_factory=dict)
    focus_location: Optional[Coordinate] = None
    focus_user_id: Optional[str] = None
    focus_mode: Optional[str] = None
    use_adjusted_durations: bool = False
    mobility: MobilityPreferences = Field(default_factory=MobilityPreferences)

    @field_validator("priority_profile")
    @classmethod
    def validate_experiment_profile(cls, value: str) -> str:
        allowed = {"balanced", "fairness", "efficiency", "quality"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"priority_profile must be one of {sorted(allowed)}")
        return normalized

    @field_validator("scoring_mode")
    @classmethod
    def validate_experiment_scoring_mode(cls, value: str) -> str:
        allowed = {"criteria_delta", "report_lambda", "advanced_priority"}
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"scoring_mode must be one of {sorted(allowed)}")
        return normalized

    @field_validator("focus_mode")
    @classmethod
    def validate_experiment_focus_mode(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return value
        allowed = {
            "none",
            "delta_weighted_participants",
            "single_user",
            "custom_location",
            "custom_location_and_delta",
        }
        normalized = value.lower().strip()
        if normalized not in allowed:
            raise ValueError(f"focus_mode must be one of {sorted(allowed)}")
        return normalized


class BaselineResult(BaseModel):
    method: str
    candidate_name: str
    t_avg_minutes: float
    t_sum_minutes: float
    t_max_minutes: float
    variance_minutes: float
    delta_t_max_pct: Optional[float]
    delta_t_avg_pct: Optional[float]
    delta_variance_pct: Optional[float]
    repeat_count: Optional[int] = None


class ExperimentStatistic(BaseModel):
    baseline_method: str
    wilcoxon_w: Optional[float]
    approximate_p_value: Optional[float]
    effect_size_dz: Optional[float]
    mean_paired_improvement_minutes: float
    interpretation: str


class TargetCheck(BaseModel):
    baseline_method: str
    max_duration_target_met: bool
    average_duration_target_met: bool
    variance_target_met: bool


class ExperimentResponse(BaseModel):
    scenario_id: str
    selected_model_candidate: str
    valid_alternatives: int
    effective_weights: EffectiveWeights
    preference_source: str
    priority_profile: str
    baselines: list[BaselineResult]
    statistics: list[ExperimentStatistic]
    target_checks: list[TargetCheck]
    summary: str


# Models that refer to classes defined further down.
ScenarioCreate.model_rebuild()
Scenario.model_rebuild()
