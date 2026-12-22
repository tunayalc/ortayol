from __future__ import annotations

import math
import statistics
import uuid

from ..config import get_settings
from ..db import dump_json, get_conn
from ..schemas import (
    CarbonInfo,
    Coordinate,
    ConstraintStatus,
    CriterionWeights,
    EffectiveWeights,
    FairnessInfo,
    PerUserDuration,
    PlaceCandidate,
    PriorityWeights,
    ProximityContribution,
    Recommendation,
    RecommendationRequest,
    RecommendationResponse,
    ScoreBreakdown,
    TimeOption,
    TimeWindow,
)
from . import opening_hours, session_store, transit_service
from .google_maps import list_candidates, list_route_metrics
from .geo import haversine_m
from .scenario import get_scenario


PROFILE_LAMBDAS: dict[str, float] = {
    "balanced": 0.5,
    "fairness": 1.0,
    "efficiency": 0.0,
    "quality": 0.5,
}

QUALITY_WEIGHTS = {
    "rating": 0.50,
    "review": 0.30,
    "category": 0.20,
}

# How much worse a trip in a typically crowded hour counts when crowds should be avoided.
CROWD_COST = {"Yoğun": 1.3, "Orta": 1.1}

ALL_DELTA_FOCUS_ID = "__all_delta__"

# kg CO2e per passenger-km, after the UK government greenhouse gas conversion factors (DESNZ 2024):
# average car with one occupant ~0.17, local bus ~0.10, metro/light rail ~0.03; "transit" is a
# bus/rail blend of 0.07. Walking and cycling count as zero. Estimates for comparison, not measurements.
EMISSION_FACTORS = {"driving": 0.17, "transit": 0.07, "walking": 0.0, "bicycling": 0.0}
CAR_FACTOR = EMISSION_FACTORS["driving"]


def jain_index(values: list[float]) -> float:
    """Jain's fairness index of travel times: 1 when everyone travels equally long, 1/n at worst."""
    squares = sum(value * value for value in values)
    if not values or squares == 0:
        return 1.0
    return (sum(values) ** 2) / (len(values) * squares)


def shown_minutes(value: float) -> int:
    """Whole minutes as the apps print them from the one-decimal value in the answer, so texts and numbers agree."""
    return math.floor(round(value, 1) + 0.5)


def fairness_label(jain: float, spread_minutes: float) -> str:
    """The gap decides: with long trips the index stays high even when one person travels an hour more."""
    if spread_minutes <= 10:
        return "Çok adil"
    if (spread_minutes <= 20 and jain >= 0.85) or (spread_minutes <= 25 and jain >= 0.95):
        return "Adil"
    return "Dengesiz"


COST_SOURCE_LABELS = {
    "manual": "Manuel maliyet",
    "google_price_level": "Google fiyat seviyesi",
    "synthetic_price_level": "Sentetik fiyat seviyesi",
    "unknown": "Bilinmiyor; nötr kabul edildi",
    "none": "Maliyet kullanılmadı",
}

FOCUS_SOURCE_LABELS = {
    "none": "Odak yakınlığı kullanılmadı",
    "focus_location": "Özel odak noktası",
    "delta_weighted_participants": "Delta ağırlıklı tüm kişiler",
    "participant_delta": "Kişi yakınlık ağırlıkları",
    "focus_user": "Seçili kişi",
    "focus_location+delta_weighted_participants": "Özel odak noktası + delta ağırlıklı tüm kişiler",
    "focus_location+focus_user": "Özel odak noktası + seçili kişi",
}


def min_max_normalize(values: list[float], invert: bool = False) -> list[float]:
    if not values:
        return []
    min_value = min(values)
    max_value = max(values)
    if max_value == min_value:
        return [1.0 for _ in values]
    else:
        normalized = [(value - min_value) / (max_value - min_value) for value in values]
    if invert:
        return [1 - value for value in normalized]
    return normalized


def google_directions_url(candidate: PlaceCandidate, mode: str | None) -> str:
    """Destination only. Without a shared mode (people travel differently) Google picks one."""
    url = f"https://www.google.com/maps/dir/?api=1&destination={candidate.lat},{candidate.lng}"
    return url + (f"&travelmode={mode}" if mode else "")


def _weights_from_lambda(lambda_value: float) -> EffectiveWeights:
    return EffectiveWeights(
        fairness=round(lambda_value, 4),
        efficiency=round(1 - lambda_value, 4),
        quality=0.0,
    )


def _normalize_priority_weights(weights: PriorityWeights) -> PriorityWeights:
    total = weights.report + weights.quality + weights.cost + weights.focus
    if total <= 0:
        raise ValueError("Gelişmiş öncelik için en az bir ağırlık sıfırdan büyük olmalıdır.")
    return PriorityWeights(
        report=round(weights.report / total, 4),
        quality=round(weights.quality / total, 4),
        cost=round(weights.cost / total, 4),
        focus=round(weights.focus / total, 4),
    )


def _normalize_criterion_weights(weights: CriterionWeights) -> CriterionWeights:
    total = weights.rating + weights.cost + weights.proximity
    if total <= 0:
        raise ValueError("Seçim kriterleri için en az bir ağırlık sıfırdan büyük olmalıdır.")
    return CriterionWeights(
        rating=round(weights.rating / total, 4),
        cost=round(weights.cost / total, 4),
        proximity=round(weights.proximity / total, 4),
    )


def resolve_effective_weights(payload: RecommendationRequest) -> tuple[EffectiveWeights, str, float]:
    if payload.advanced_preferences_enabled:
        missing = [
            name
            for name, value in {
                "fairness_weight": payload.fairness_weight,
                "efficiency_weight": payload.efficiency_weight,
                "quality_weight": payload.quality_weight,
            }.items()
            if value is None
        ]
        if missing:
            raise ValueError(f"Gelişmiş tercihler için şu değerler zorunludur: {', '.join(missing)}")
        fairness = float(payload.fairness_weight or 0)
        efficiency = float(payload.efficiency_weight or 0)
        total = fairness + efficiency
        if total <= 0:
            raise ValueError("λ hesaplamak için adalet veya verimlilik ağırlığı sıfırdan büyük olmalıdır.")
        lambda_value = round(fairness / total, 4)
        return _weights_from_lambda(lambda_value), "advanced_lambda_weights", lambda_value

    if payload.lambda_value is not None:
        return _weights_from_lambda(payload.lambda_value), "lambda", payload.lambda_value

    lambda_value = PROFILE_LAMBDAS[payload.priority_profile]
    return _weights_from_lambda(lambda_value), f"profile:{payload.priority_profile}", lambda_value


def _in_categories(candidate: PlaceCandidate, categories: list[str]) -> bool:
    name = candidate.name.lower()
    return any(item.lower() in candidate.category.lower() or item.lower() in name for item in categories)


def _quality_details(candidates: list[PlaceCandidate], categories: list[str]) -> dict[str, dict[str, float]]:
    rated = [candidate for candidate in candidates if candidate.rating > 0]
    known_ratings = dict(zip([candidate.id for candidate in rated], min_max_normalize([candidate.rating for candidate in rated])))
    ratings = [known_ratings.get(candidate.id, 0.5) for candidate in candidates]
    reviews = min_max_normalize([float(candidate.review_count) for candidate in candidates])
    scores: dict[str, dict[str, float]] = {}
    for index, candidate in enumerate(candidates):
        category_match = 1.0 if _in_categories(candidate, categories) else 0.0
        quality_norm = (
            QUALITY_WEIGHTS["rating"] * ratings[index]
            + QUALITY_WEIGHTS["review"] * reviews[index]
            + QUALITY_WEIGHTS["category"] * category_match
        )
        scores[candidate.id] = {
            "quality_norm": quality_norm,
            "rating_norm": ratings[index],
            "review_norm": reviews[index],
            "category_match": category_match,
        }
    return scores


def _cost_details(
    candidates: list[PlaceCandidate],
    manual_costs: dict[str, float],
) -> dict[str, dict[str, float | str | None]]:
    raw_values: dict[str, float | None] = {}
    sources: dict[str, str] = {}
    for candidate in candidates:
        if candidate.id in manual_costs:
            raw_values[candidate.id] = float(manual_costs[candidate.id])
            sources[candidate.id] = "manual"
        elif candidate.manual_cost is not None:
            raw_values[candidate.id] = float(candidate.manual_cost)
            sources[candidate.id] = "manual"
        elif candidate.price_level is not None:
            raw_values[candidate.id] = float(candidate.price_level)
            sources[candidate.id] = "google_price_level" if candidate.provider == "google" else "synthetic_price_level"
        else:
            raw_values[candidate.id] = None
            sources[candidate.id] = "unknown"

    known_items = [(candidate_id, value) for candidate_id, value in raw_values.items() if value is not None]
    normalized_known = min_max_normalize([float(value) for _candidate_id, value in known_items], invert=True)
    known_scores = {
        candidate_id: normalized_known[index]
        for index, (candidate_id, _value) in enumerate(known_items)
    }
    if "manual" in sources.values() and any(source.endswith("price_level") for source in sources.values()):
        # TRY and Google's ordinal price levels cannot share a numeric scale.
        known_scores = {candidate_id: 0.5 for candidate_id in raw_values}
    return {
        candidate.id: {
            "cost_norm": known_scores.get(candidate.id, 0.5),
            "cost_value": raw_values[candidate.id],
            "cost_source": sources[candidate.id],
        }
        for candidate in candidates
    }


def _cost_source_label(source: str) -> str:
    return COST_SOURCE_LABELS.get(source, source)


def _focus_source_label(source: str) -> str:
    return FOCUS_SOURCE_LABELS.get(source, source)


def _resolve_focus_mode(
    focus_location: Coordinate | None,
    focus_user_id: str | None,
    focus_mode: str | None,
    advanced_priority_enabled: bool,
) -> str:
    if focus_mode:
        return focus_mode
    if focus_location is not None and focus_user_id == ALL_DELTA_FOCUS_ID:
        return "custom_location_and_delta"
    if focus_location is not None:
        return "custom_location"
    if focus_user_id == ALL_DELTA_FOCUS_ID:
        return "delta_weighted_participants"
    if focus_user_id:
        return "single_user"
    if advanced_priority_enabled:
        return "delta_weighted_participants"
    return "none"


def _focus_groups(
    scenario_users: dict[str, object],
    focus_location: Coordinate | None,
    focus_user_id: str | None,
    focus_mode: str,
) -> tuple[list[list[tuple[float, float, float]]], str]:
    groups: list[list[tuple[float, float, float]]] = []
    sources: list[str] = []
    if focus_mode == "none":
        return groups, "none"
    if focus_mode in {"custom_location", "custom_location_and_delta"}:
        if focus_location is None:
            raise ValueError("Odak noktası için Google Maps linki veya lat,lng koordinatı gereklidir.")
        groups.append([(focus_location.lat, focus_location.lng, 1.0)])
        sources.append("focus_location")
    if focus_mode in {"delta_weighted_participants", "custom_location_and_delta"}:
        groups.append(
            [
                (user.lat, user.lng, max(float(user.delta_weight), 0.001))
                for user in scenario_users.values()
            ]
        )
        sources.append("delta_weighted_participants")
    if focus_mode == "single_user":
        if not focus_user_id or focus_user_id == ALL_DELTA_FOCUS_ID:
            raise ValueError("Tek kişiye yakınlık için geçerli bir odak kişi seçilmelidir.")
        user = scenario_users.get(focus_user_id)
        if user is None:
            raise ValueError("Odak kişi bulunamadı.")
        groups.append([(user.lat, user.lng, max(float(user.delta_weight), 0.001))])
        sources.append("focus_user")
    return groups, "+".join(sources) if sources else "none"


def _focus_details(
    candidates: list[PlaceCandidate],
    groups: list[list[tuple[float, float, float]]],
) -> dict[str, float]:
    if not groups:
        return {candidate.id: 0.5 for candidate in candidates}
    group_scores: list[list[float]] = []
    for group in groups:
        distances = []
        total_weight = sum(weight for _lat, _lng, weight in group)
        for candidate in candidates:
            weighted_distance = (
                sum(
                    haversine_m(candidate.lat, candidate.lng, lat, lng) * weight
                    for lat, lng, weight in group
                )
                / total_weight
            )
            distances.append(weighted_distance)
        group_scores.append(min_max_normalize(distances, invert=True))

    return {
        candidate.id: sum(scores[index] for scores in group_scores) / len(group_scores)
        for index, candidate in enumerate(candidates)
    }


def _effective_scoring_mode(payload: RecommendationRequest) -> str:
    if payload.scoring_mode != "criteria_delta":
        return payload.scoring_mode
    if payload.advanced_priority_enabled:
        return "advanced_priority"
    if (
        payload.lambda_value is not None
        or payload.advanced_preferences_enabled
        or payload.priority_profile != "balanced"
    ):
        return "report_lambda"
    return "criteria_delta"


def _normalized_participant_weights(
    scenario_users: dict[str, object],
    overrides: dict[str, float],
) -> dict[str, float]:
    raw_weights: dict[str, float] = {}
    for user_id, user in scenario_users.items():
        raw = overrides.get(user_id, getattr(user, "delta_weight", 1.0))
        if raw < 0:
            raise ValueError("Kişi yakınlık ağırlıkları negatif olamaz.")
        raw_weights[user_id] = float(raw)
    total = sum(raw_weights.values())
    if total <= 0:
        raise ValueError("Kişi yakınlığı için en az bir kişi ağırlığı sıfırdan büyük olmalıdır.")
    return {user_id: weight / total for user_id, weight in raw_weights.items()}


def _participant_proximity_details(
    candidates: list[PlaceCandidate],
    scenario_users: dict[str, object],
    participant_weights: dict[str, float],
) -> dict[str, dict[str, object]]:
    if not scenario_users:
        return {
            candidate.id: {"proximity_norm": 0.5, "contributions": []}
            for candidate in candidates
        }
    closeness_by_user: dict[str, list[float]] = {}
    distances_by_user: dict[str, list[float]] = {}
    for user_id, user in scenario_users.items():
        distances = [
            haversine_m(candidate.lat, candidate.lng, user.lat, user.lng)
            for candidate in candidates
        ]
        distances_by_user[user_id] = distances
        closeness_by_user[user_id] = min_max_normalize(distances, invert=True)

    details: dict[str, dict[str, object]] = {}
    for candidate_index, candidate in enumerate(candidates):
        contributions: list[ProximityContribution] = []
        proximity_norm = 0.0
        for user_id, user in scenario_users.items():
            weight = participant_weights[user_id]
            closeness = closeness_by_user[user_id][candidate_index]
            component = weight * closeness
            proximity_norm += component
            contributions.append(
                ProximityContribution(
                    user_id=user_id,
                    label=user.label,
                    weight=round(weight, 4),
                    closeness_norm=round(closeness, 4),
                    component=round(component, 4),
                    distance_km=round(distances_by_user[user_id][candidate_index] / 1000, 2),
                )
            )
        contributions.sort(key=lambda item: item.component, reverse=True)
        details[candidate.id] = {
            "proximity_norm": proximity_norm,
            "contributions": contributions,
        }
    return details


def _window_warnings(scenario, trips: dict, metrics: list) -> list[str]:
    window = scenario.time_window
    if window is None:
        return []
    riders = [user for user in scenario.users if (user.travel_mode or scenario.travel_mode) == "transit"]
    fetched = session_store.get_route_time(scenario.id)
    google = f"Google'dan alınan süreler {fetched} buluşmasına göredir." if fetched else ""
    if not riders:
        return [f"Saat seçimi yalnızca toplu taşıma sürelerini karşılaştırır. Grupta toplu taşıma kullanan olmadığı için saat önerilmedi. {google}".strip()]
    if not trips and (notes := transit_service.timetable_notes(scenario) if transit_service.covers(scenario) else None) is not None:
        return [f"{transit_service.attribution(scenario)} sefer verisinde bu gün ve saatler için uygun sefer bulunamadı; saatler karşılaştırılmadı. {google}".strip(), *notes]
    if not trips:
        names = ", ".join(spec["name"] for spec in transit_service.capability().values() if spec["available"]) or "henüz hiçbir şehir"
        return [f"En iyi saat yalnızca açık sefer verisi olan şehirlerde ({names}) önerilebilir. Bu grupta saatler karşılaştırılmadı. {google}".strip()]
    notes = [f"Toplu taşıma süreleri {transit_service.attribution(scenario)} sefer verisiyle, buluşma saatinde orada olacak "
             "şekilde hesaplandı; yürüme, bekleme ve aktarma dahil, gecikmeler dahil değil."]
    if any(mode != "transit" for mode in ((user.travel_mode or scenario.travel_mode) for user in scenario.users)):
        notes.append(f"Araç, yürüme ve bisiklet süreleri saatler arasında değişmez. {google}".strip())
    if session_store.centre_moved(scenario.id):
        notes.append("Mekânlar haritadaki orta nokta yerine herkesin toplu taşımayla daha çabuk ulaştığı bölgede arandı.")
    served = {user_id for user_id, _ in trips}
    paid = {metric.user_id for metric in metrics if metric.provider == "google"}
    missing = [user.label for user in riders if user.id not in served and user.id in paid]
    if missing:
        notes.append(f"{', '.join(missing)} için bu saatlerde tarifede uygun sefer bulunamadı; süresi Google'dan alındı ve saate göre değişmez.")
    return notes + transit_service.timetable_notes(scenario)


SKIPPED = {"closed": "mekân kapalı", "late": "yetişmek için yola çıkma zamanı geçti", "no_trip": "herkes için uygun sefer yok"}


def _time_reason(longest: dict[str, float], chosen: str, skipped: set[str], crowds: bool = False) -> str | None:
    """Why this meeting time: only what the compared times really show. ``skipped``: why other times fell out."""
    if len(longest) < 2:
        why = " veya ".join(text for key, text in SKIPPED.items() if key in skipped)
        return f"Bu mekân için uyan tek saat bu; diğer saatlerde {why}." if why else None
    best, worst = min(longest, key=longest.get), max(longest, key=longest.get)
    here, low, high = (shown_minutes(longest[slot]) for slot in (chosen, best, worst))
    if high - low <= 1:
        return "Denenen saatlerde yolculuk süreleri neredeyse aynı."
    if round(longest[chosen], 1) == round(longest[best], 1):
        return f"Denenen saatler içinde en uzun yolculuk bu saatte en kısa: {here} dk ({worst} için {high} dk)."
    compared = f"En uzun yolculuk bu saatte {here} dk, {best} için {low} dk." if here != low else f"En uzun yolculuk bu saatte {here} dk; {best} ile arasında bir dakikadan az fark var."
    return f"{compared} Seçimde ortalama süre{', kişi ağırlıkları ve kalabalık' if crowds else ' ve kişi ağırlıkları'} da sayıldı."


def _no_result_reasons(dropped: dict[str, int], blocked_people: list[str], shortest: float | None, payload, window) -> list[str]:
    """Say which condition emptied the list, so the user changes the right one."""
    reasons = []
    if dropped.get("time") and window:
        who = f"{', '.join(blocked_people)} için" if blocked_people else "Herkes için aynı saatte uyan"
        reasons.append(f"{window.start}–{window.end} arasında {who} toplu taşıma seferi bulunamadı. Başka bir saat aralığı veya ulaşım biçimi deneyin.")
    if dropped.get("late") and window:
        reasons.append(f"{window.start}–{window.end} arasındaki saatlere yetişmek için yola çıkma zamanı geçti. Daha geç bir saat aralığı veya başka bir gün seçin.")
    if dropped.get("duration") and shortest is not None:
        reasons.append(f"En fazla süre sınırı ({payload.max_duration_minutes:g} dk) bütün mekânları eledi; en kısa seçenekte en uzun yol {math.ceil(shortest)} dk.")
    if dropped.get("closed") and window:
        reasons.append(f"{dropped['closed']} mekân Google'daki çalışma saatlerine göre {window.start}–{window.end} arasında kapalı.")
    if dropped.get("rating"):
        reasons.append(f"{dropped['rating']} mekân en az {payload.min_rating:g} puan koşuluna uymadı.")
    if dropped.get("accessible"):
        reasons.append(f"{dropped['accessible']} mekânın basamaksız girişi Google'da doğrulanmıyor.")
    if dropped.get("feature"):
        reasons.append("Sessizlik ve alkolsüz mekân koşulları veri kaynağından doğrulanamaz; bu koşullarla mekân önerilemez.")
    if dropped.get("budget"):
        reasons.append("Bütçe sınırı için mekânlara kişi başı TL tutarı girilmeli; Google TL fiyatı vermez.")
    if dropped.get("category"):
        reasons.append("Bulunan mekânlar seçtiğiniz türlere uymuyor.")
    return reasons


def recommend(payload: RecommendationRequest) -> RecommendationResponse:
    from .conditions import condition_warnings
    scenario = get_scenario(payload.scenario_id)
    ranking = session_store.start_ranking(payload.scenario_id)
    if payload.time_window and payload.time_window != scenario.time_window:
        scenario = scenario.model_copy(update={"time_window": transit_service.upcoming(payload.time_window)})
        session_store.update_scenario(scenario)
    elif scenario.time_window and TimeWindow.minutes(scenario.time_window.slots()[-1]) * 60 < transit_service.seconds_into(scenario.time_window.date):
        raise ValueError("Bu saat aralığı bugün için geçti. Daha geç bir saat veya başka bir gün seçin.")
    candidates = list_candidates(payload.scenario_id)
    metrics = list_route_metrics(payload.scenario_id)
    if not candidates:
        raise ValueError("Aday mekân bulunamadı. Önce /candidates/search uç noktası çalıştırılmalıdır.")
    if not metrics:
        raise ValueError("Rota matrisi bulunamadı. Önce /routes/matrix uç noktası çalıştırılmalıdır.")
    if get_settings().production:
        expected = {(user.id, candidate.id) for user in scenario.users for candidate in candidates}
        actual = {(metric.user_id, metric.candidate_id) for metric in metrics if metric.provider in {"google", "gtfs"}}
        if actual != expected:
            raise ValueError("Rota matrisi eksik. Öneri için tüm kişi ve mekân rotalarını tamamlayın.")

    by_candidate: dict[str, list] = {candidate.id: [] for candidate in candidates}
    for metric in metrics:
        by_candidate.setdefault(metric.candidate_id, []).append(metric)

    complete_candidates = [
        candidate for candidate in candidates if len(by_candidate.get(candidate.id, [])) == len(scenario.users)
    ]
    if not complete_candidates:
        raise ValueError("Tam rota matrisi olan aday bulunamadı.")
    dropped: dict[str, int] = {}

    def keep(reason: str, test) -> None:
        nonlocal complete_candidates
        kept = [candidate for candidate in complete_candidates if test(candidate)]
        if len(kept) < len(complete_candidates):
            dropped[reason] = dropped.get(reason, 0) + len(complete_candidates) - len(kept)
        complete_candidates = kept

    if payload.min_rating is not None:
        keep("rating", lambda candidate: candidate.rating >= payload.min_rating)
    if payload.categories:
        wanted = payload.categories
    elif payload.category:
        wanted = scenario.categories if payload.category in scenario.categories else [payload.category]
    else:
        wanted = []
    if wanted:
        keep("category", lambda candidate: _in_categories(candidate, wanted))
    keep("category", lambda candidate: candidate.category not in payload.conditions.excluded_categories)
    required = set(payload.conditions.required_features)
    if required - {"accessible"}:
        # Quietness and alcohol-free service cannot be verified from the data source: no false matches.
        keep("feature", lambda candidate: False)
    if scenario.accessible or "accessible" in required:
        keep("accessible", lambda candidate: bool(candidate.accessibility and candidate.accessibility.wheelchair_entrance))
    if payload.conditions.budget_limit:
        limit = payload.conditions.budget_limit
        per_person_limit = limit.amount / len(scenario.users) if limit.scope == "group" else limit.amount
        # Only user-entered per-person TRY costs can be compared with a TRY limit.
        keep("budget", lambda candidate: (cost := payload.manual_candidate_costs.get(candidate.id, candidate.manual_cost)) is not None
             and cost <= per_person_limit)

    user_by_id = {user.id: user for user in scenario.users}
    participant_weights = _normalized_participant_weights(user_by_id, payload.participant_proximity_weights)
    mean_weight = statistics.fmean(participant_weights.values())
    modes = {user.travel_mode or scenario.travel_mode for user in scenario.users}
    shared_mode = next(iter(modes)) if len(modes) == 1 else None
    window = scenario.time_window
    trips = transit_service.transit_trips(scenario, candidates) if window else {}
    # Without timetable data the meeting time changes nothing, so there is a single, timeless option.
    slots: list[str | None] = window.slots() if window and trips else [None]
    if window:
        keep("closed", lambda candidate: opening_hours.open_sometime(candidate, window))
    options: dict[str, list[dict]] = {}
    longest_by_slot: dict[tuple[str, str | None], float] = {}
    skipped: dict[str, set[str]] = {}  # per venue, why some of the times were not compared
    now = transit_service.seconds_into(window.date) if window else 0.0
    shortest_dropped: float | None = None
    for candidate, (slot_index, slot) in ((c, pair) for c in complete_candidates for pair in enumerate(slots)):
        if slot is not None and not opening_hours.is_open(candidate, window.date, slot):
            skipped.setdefault(candidate.id, set()).add("closed")
            continue
        candidate_metrics = by_candidate[candidate.id]
        seconds_by_user, leave_by_user, rides_by_user = {}, {}, {}
        for metric in candidate_metrics:
            timetable = trips.get((metric.user_id, candidate.id)) if slot is not None else None
            if timetable is None and metric.provider == "gtfs":
                # The timetable time of an earlier window; on this day the person has no service.
                seconds_by_user[metric.user_id] = None
            elif timetable is None:
                seconds_by_user[metric.user_id] = metric.duration_seconds
                if slot is not None:
                    leave_by_user[metric.user_id] = TimeWindow.minutes(slot) * 60 - metric.duration_seconds
            else:
                trip = timetable[slot_index]
                seconds_by_user[metric.user_id] = trip.seconds if trip else None
                leave_by_user[metric.user_id] = trip.depart if trip else 0
                rides_by_user[metric.user_id] = trip.rides if trip else None
        if any(value is None for value in seconds_by_user.values()):
            skipped.setdefault(candidate.id, set()).add("no_trip")  # someone cannot get there by transit at this time
            continue
        if slot is not None and transit_service.too_late(min(leave_by_user.values()), now):
            skipped.setdefault(candidate.id, set()).add("late")
            continue
        raw_durations = [seconds_by_user[metric.user_id] / 60 for metric in candidate_metrics]
        longest_by_slot[(candidate.id, slot)] = max(raw_durations)
        adjusted_durations = [
            (seconds_by_user[metric.user_id] / 60) * user_by_id[metric.user_id].delta_weight
            for metric in candidate_metrics
        ]
        durations = adjusted_durations if payload.use_adjusted_durations else raw_durations
        distances = [metric.distance_meters / 1000 for metric in candidate_metrics]
        user_modes = [user_by_id[metric.user_id].travel_mode or scenario.travel_mode for metric in candidate_metrics]
        co2 = [0.0 if rides_by_user.get(metric.user_id) == 0 else distance * EMISSION_FACTORS.get(mode, CAR_FACTOR)
               for metric, distance, mode in zip(candidate_metrics, distances, user_modes)]
        # Fairness counts a minute of a person with weight 2 like two minutes of the others.
        felt = [value * participant_weights[metric.user_id] / mean_weight for metric, value in zip(candidate_metrics, raw_durations)]
        t_avg = statistics.mean(durations)
        t_sum = sum(durations)
        t_max = max(durations)
        variance = statistics.pvariance(durations) if len(durations) > 1 else 0.0
        if payload.max_duration_minutes is not None and t_max > payload.max_duration_minutes:
            shortest_dropped = t_max if shortest_dropped is None else min(shortest_dropped, t_max)
            continue
        options.setdefault(candidate.id, []).append(
            {
                "candidate": candidate,
                "metrics": candidate_metrics,
                "durations": durations,
                "raw_durations": raw_durations,
                "adjusted_durations": adjusted_durations,
                "distances": distances,
                "t_avg": t_avg,
                "t_sum": t_sum,
                "t_max": t_max,
                "variance": variance,
                "co2": co2,
                "group_co2": sum(co2),
                "car_baseline": sum(distances) * CAR_FACTOR,
                "jain": jain_index(raw_durations),
                "felt_max": max(felt),
                "felt_avg": statistics.fmean(felt),
                "felt_jain": jain_index(felt),
                "spread": max(raw_durations) - min(raw_durations),
                "shown_spread": shown_minutes(max(raw_durations)) - shown_minutes(min(raw_durations)),
                "slot": slot,
                "seconds_by_user": seconds_by_user,
                "leave_by_user": leave_by_user,
                "rides_by_user": rides_by_user,
            }
        )
    # First the time, then the place: each venue goes on with the meeting time that suits everyone best
    # (the shortest longest trip, then the shortest average; the earlier time when nothing differs).
    has_transit = any((user.travel_mode or scenario.travel_mode) == "transit" for user in scenario.users)

    def time_cost(item: dict) -> float:
        cost = item["felt_max"] + 0.5 * item["felt_avg"]
        if payload.mobility.avoid_crowds and item["slot"] and has_transit:
            cost *= CROWD_COST.get(transit_service.crowd_level(window.date, item["slot"]), 1.0)
        return cost

    stats = [min(items, key=time_cost) for items in options.values()]
    if not stats and complete_candidates:
        late = any("late" in reasons for reasons in skipped.values())
        dropped["duration" if longest_by_slot else "late" if late else "time"] = len(complete_candidates)
    # People for whom no venue has a trip at any time in the window.
    outdated = {(metric.user_id, metric.candidate_id) for metric in metrics if metric.provider == "gtfs"} - set(trips)
    blocked_people = [user.label for user in scenario.users if dropped.get("time")
                      and all((pair := (user.id, candidate.id)) in outdated or pair in trips and not any(trips[pair]) for candidate in complete_candidates)]
    effective_scoring_mode = _effective_scoring_mode(payload)
    if len(stats) < 3 and effective_scoring_mode != "criteria_delta":
        raise ValueError("Bu puanlama biçimi için filtrelerden sonra en az üç geçerli alternatif gereklidir.")

    effective_weights, preference_source, effective_lambda = resolve_effective_weights(payload)
    priority_weights = (
        _normalize_priority_weights(payload.priority_weights)
        if effective_scoring_mode == "advanced_priority"
        else PriorityWeights(report=1.0, quality=0.0, cost=0.0, focus=0.0)
    )
    criterion_weights = (
        _normalize_criterion_weights(payload.criterion_weights)
        if effective_scoring_mode == "criteria_delta"
        else CriterionWeights(rating=0.0, cost=0.0, proximity=0.0)
    )
    decision_mode = effective_scoring_mode
    fairness_values = min_max_normalize([item["t_max"] for item in stats], invert=True)
    mobility_minimax = min_max_normalize([item["felt_max"] for item in stats], invert=True)
    carbon_values = min_max_normalize([item["group_co2"] for item in stats], invert=True)
    mobility_fairness = payload.mobility.fairness / 100
    mobility_carbon = payload.mobility.carbon / 100
    efficiency_values = min_max_normalize([item["t_sum"] for item in stats], invert=True)
    quality = _quality_details([item["candidate"] for item in stats], scenario.categories or [scenario.category])
    cost = _cost_details([item["candidate"] for item in stats], payload.manual_candidate_costs)
    effective_focus_mode = _resolve_focus_mode(
        payload.focus_location,
        payload.focus_user_id,
        payload.focus_mode,
        effective_scoring_mode == "advanced_priority",
    )
    focus_groups, focus_source = _focus_groups(
        user_by_id,
        payload.focus_location,
        payload.focus_user_id,
        effective_focus_mode,
    )
    focus_source_label = _focus_source_label(focus_source)
    focus = _focus_details([item["candidate"] for item in stats], focus_groups)
    proximity = _participant_proximity_details(
        [item["candidate"] for item in stats],
        user_by_id,
        participant_weights,
    )

    ranked = []
    for index, item in enumerate(stats):
        fairness_norm = fairness_values[index]
        efficiency_norm = efficiency_values[index]
        quality_info = quality[item["candidate"].id]
        quality_score = quality_info["quality_norm"]
        cost_info = cost[item["candidate"].id]
        if cost_info["cost_source"] == "manual":
            item["candidate"] = item["candidate"].model_copy(update={"manual_cost": cost_info["cost_value"]})
        cost_norm = float(cost_info["cost_norm"])
        focus_norm = focus[item["candidate"].id]
        proximity_info = proximity[item["candidate"].id]
        proximity_norm = float(proximity_info["proximity_norm"])
        rating_norm = float(quality_info["rating_norm"])
        report_score = (
            effective_weights.fairness * fairness_norm
            + effective_weights.efficiency * efficiency_norm
        )
        score = report_score
        if effective_scoring_mode == "advanced_priority":
            score = (
                priority_weights.report * report_score
                + priority_weights.quality * quality_score
                + priority_weights.cost * cost_norm
                + priority_weights.focus * focus_norm
            )
        elif effective_scoring_mode == "criteria_delta":
            score = (
                criterion_weights.rating * rating_norm
                + criterion_weights.cost * cost_norm
                + criterion_weights.proximity * proximity_norm
            )
        # Fairness blends "shortest longest trip" (minimax) with how evenly the time is shared (Jain).
        fairness_score = 0.5 * mobility_minimax[index] + 0.5 * item["felt_jain"]
        carbon_norm = carbon_values[index]
        if effective_scoring_mode == "criteria_delta" and (mobility_fairness or mobility_carbon):
            score = (
                (1 - mobility_fairness - mobility_carbon) * score
                + mobility_fairness * fairness_score
                + mobility_carbon * carbon_norm
            )
        crowd = transit_service.crowd_level(window.date, item["slot"]) if item["slot"] and has_transit else None
        crowd_norm = {"Yoğun": 0.85, "Orta": 0.95}.get(crowd, 1.0)
        if payload.mobility.avoid_crowds:
            score *= crowd_norm
        ranked.append(
            {
                **item,
                "fairness_norm": fairness_norm,
                "efficiency_norm": efficiency_norm,
                "report_score": report_score,
                "quality_score": quality_score,
                "quality_info": quality_info,
                "cost_info": cost_info,
                "cost_norm": cost_norm,
                "focus_norm": focus_norm,
                "proximity_norm": proximity_norm,
                "proximity_contributions": proximity_info["contributions"],
                "rating_norm": rating_norm,
                "fairness_score": fairness_score,
                "carbon_norm": carbon_norm,
                "crowd": crowd,
                "crowd_norm": crowd_norm,
                "score": score,
            }
        )

    ranked.sort(key=lambda item: (item["score"], item["quality_score"], item["candidate"].rating), reverse=True)
    recommendations: list[Recommendation] = []
    for rank, item in enumerate(ranked[: payload.k], 1):
        per_user = []
        co2_by_user = {metric.user_id: value for metric, value in zip(item["metrics"], item["co2"])}
        for metric in item["metrics"]:
            user = user_by_id[metric.user_id]
            raw_duration = item["seconds_by_user"][metric.user_id] / 60
            adjusted_duration = raw_duration * user.delta_weight
            per_user.append(
                PerUserDuration(
                    user_id=user.id,
                    label=user.label,
                    duration_minutes=round(adjusted_duration if payload.use_adjusted_durations else raw_duration, 1),
                    distance_km=round(metric.distance_meters / 1000, 2),
                    raw_duration_minutes=round(raw_duration, 1),
                    adjusted_duration_minutes=round(adjusted_duration, 1),
                    delta_weight=round(user.delta_weight, 2),
                    travel_mode=user.travel_mode or scenario.travel_mode,
                    co2_kg=round(co2_by_user[metric.user_id], 2),
                    rides=item["rides_by_user"].get(metric.user_id),
                    leave_at=transit_service.clock(item["leave_by_user"][metric.user_id]) if item["slot"] else None,
                )
            )
        per_user.sort(key=lambda row: row.user_id)
        if effective_scoring_mode == "criteria_delta":
            strongest_people = sorted(
                item["proximity_contributions"],
                key=lambda contribution: contribution.component,
                reverse=True,
            )[:2]
            people_text = ", ".join(
                f"{person.label} {person.distance_km:.1f} km"
                for person in strongest_people
            )
            explanation = (
                f"Puan {item['rating_norm']:.2f}, fiyat uygunluğu {item['cost_norm']:.2f} "
                f"ve kişi yakınlığı {item['proximity_norm']:.2f} skorlarıyla seçildi."
            )
            if people_text:
                explanation += f" Yakınlıkta en belirgin katkı: {people_text}."
            shares = [f"%{value:g} {name}" for value, name in ((payload.mobility.fairness, "adil yolculuk"), (payload.mobility.carbon, "düşük karbon")) if value]
            if shares:
                explanation = f"Sıralamanın {' ve '.join(shares)} önceliğinden geldi. " + explanation
        else:
            explanation = (
                f"En uzun yolculuk {item['t_max']:.1f} dk, toplam grup süresi {item['t_sum']:.1f} dk. "
                f"λ={effective_lambda:.2f}; kalite skoru yalnızca eşitlik bozucu/açıklama bileşeni olarak kullanıldı."
            )
        if payload.use_adjusted_durations and effective_scoring_mode != "criteria_delta":
            explanation += " Kişisel delta katsayıları süre metriklerine uygulandı."
        if effective_scoring_mode == "advanced_priority":
            explanation += " Gelişmiş kullanıcı öncelikleri final skora dahil edildi."
            if priority_weights.focus > 0:
                explanation += f" Odak yakınlığı {focus_source_label} yaklaşımıyla hesaplandı."
        directions_note = (
            "Gizlilik için bağlantı yalnızca hedef mekânı içerir; "
            "başlangıç konumu Google Maps üzerinde kullanıcı tarafından seçilir."
        )
        min_rating_passed = payload.min_rating is None or item["candidate"].rating >= payload.min_rating
        max_duration_passed = (
            payload.max_duration_minutes is None
            or item["t_max"] <= payload.max_duration_minutes
        )
        recommendations.append(
            Recommendation(
                rank=rank,
                candidate=item["candidate"].model_copy(
                    update={"manual_cost": payload.manual_candidate_costs.get(item["candidate"].id)}
                ),
                score=round(item["score"], 4),
                fairness_norm=round(item["fairness_norm"], 4),
                efficiency_norm=round(item["efficiency_norm"], 4),
                quality_score=round(item["quality_score"], 4),
                t_avg_minutes=round(item["t_avg"], 2),
                t_sum_minutes=round(item["t_sum"], 2),
                t_max_minutes=round(item["t_max"], 2),
                variance_minutes=round(item["variance"], 2),
                per_user=per_user,
                explanation=explanation,
                directions_url=google_directions_url(item["candidate"], shared_mode),
                directions_note=directions_note,
                effective_weights=effective_weights,
                preference_source=preference_source,
                priority_profile=payload.priority_profile,
                score_breakdown=ScoreBreakdown(
                    fairness_component=round(effective_weights.fairness * item["fairness_norm"], 4),
                    efficiency_component=round(effective_weights.efficiency * item["efficiency_norm"], 4),
                    quality_component=round(priority_weights.quality * item["quality_score"], 4),
                    rating_component=round(criterion_weights.rating * item["rating_norm"], 4),
                    report_component=round(priority_weights.report * item["report_score"], 4),
                    cost_component=round(
                        (
                            criterion_weights.cost
                            if effective_scoring_mode == "criteria_delta"
                            else priority_weights.cost
                        )
                        * item["cost_norm"],
                        4,
                    ),
                    focus_component=round(priority_weights.focus * item["focus_norm"], 4),
                    proximity_component=round(criterion_weights.proximity * item["proximity_norm"], 4),
                    fairness_norm=round(item["fairness_norm"], 4),
                    efficiency_norm=round(item["efficiency_norm"], 4),
                    quality_norm=round(item["quality_score"], 4),
                    report_score=round(item["report_score"], 4),
                    cost_norm=round(item["cost_norm"], 4),
                    focus_norm=round(item["focus_norm"], 4),
                    proximity_norm=round(item["proximity_norm"], 4),
                    rating_norm=round(item["quality_info"]["rating_norm"], 4),
                    review_norm=round(item["quality_info"]["review_norm"], 4),
                    category_match=round(item["quality_info"]["category_match"], 4),
                    proximity_contributions=item["proximity_contributions"],
                    fairness_score=round(item["fairness_score"], 4),
                    carbon_norm=round(item["carbon_norm"], 4),
                    mobility_fairness_component=round(mobility_fairness * item["fairness_score"], 4),
                    mobility_carbon_component=round(mobility_carbon * item["carbon_norm"], 4),
                    crowd_norm=round(item["crowd_norm"], 4),
                ),
                constraint_status=ConstraintStatus(
                    category_match=item["quality_info"]["category_match"] > 0,
                    min_rating_passed=min_rating_passed,
                    max_duration_passed=max_duration_passed,
                    complete_route_matrix=len(item["metrics"]) == len(scenario.users),
                ),
                decision_mode=decision_mode,
                priority_weights=priority_weights,
                criterion_weights=criterion_weights,
                cost_source=_cost_source_label(str(item["cost_info"]["cost_source"])),
                focus_source="Kişi yakınlık ağırlıkları"
                if effective_scoring_mode == "criteria_delta"
                else focus_source_label,
                focus_mode="participant_delta"
                if effective_scoring_mode == "criteria_delta"
                else effective_focus_mode,
                fairness=FairnessInfo(
                    jain_index=round(item["jain"], 3),
                    spread_minutes=item["shown_spread"],
                    label=fairness_label(item["jain"], item["spread"]),
                ),
                carbon=CarbonInfo(
                    group_co2_kg=round(item["group_co2"], 2),
                    car_baseline_kg=round(item["car_baseline"], 2),
                    saved_vs_car_kg=round(max(0.0, item["car_baseline"] - item["group_co2"]), 2),
                ),
                accessible_verified=bool(item["candidate"].accessibility and item["candidate"].accessibility.wheelchair_entrance),
                meeting_time=transit_service.meeting_label(window.date, item["slot"]) if item["slot"] else None,
                meeting_at=f"{window.date}T{item['slot']}" if window and item["slot"] else None,
                opening_hours=opening_hours.hours_text(item["candidate"], window.date) if window else None,
                crowd_level=item["crowd"],
                time_reason=_time_reason({slot: value for (venue, slot), value in longest_by_slot.items() if venue == item["candidate"].id},
                                         item["slot"], skipped.get(item["candidate"].id, set()), payload.mobility.avoid_crowds) if item["slot"] else None,
                time_options=[
                    TimeOption(time=slot, longest_minutes=round(value, 1) if (value := longest_by_slot.get((item["candidate"].id, slot))) is not None else None)
                    for slot in slots if slot is not None
                ],
            )
        )

    session_store.put_results(scenario.id, {
        item.candidate.id: {"address": item.candidate.address, "meeting_time": item.meeting_time, "meeting_at": item.meeting_at, "directions_url": item.directions_url,
                            "opening_hours": item.opening_hours, "accessible_verified": item.accessible_verified,
                            "people": {row.user_id: {"minutes": shown_minutes(row.raw_duration_minutes), "leave_at": row.leave_at} for row in item.per_user}}
        for item in recommendations
    }, ranking)
    run_id = str(uuid.uuid4())
    if not scenario.session_only:
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO recommendation_runs (id, scenario_id, lambda_value, k, filters_json, results_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    run_id,
                    payload.scenario_id,
                    effective_lambda if effective_lambda is not None else 0,
                    payload.k,
                    dump_json(
                        {
                            "max_duration_minutes": payload.max_duration_minutes,
                            "min_rating": payload.min_rating,
                            "category": payload.category,
                            "categories": payload.categories,
                            "priority_profile": payload.priority_profile,
                            "advanced_preferences_enabled": payload.advanced_preferences_enabled,
                            "effective_weights": effective_weights.model_dump(),
                            "lambda_value": effective_lambda,
                            "preference_source": preference_source,
                            "advanced_priority_enabled": payload.advanced_priority_enabled,
                            "priority_weights": priority_weights.model_dump(),
                            "scoring_mode": effective_scoring_mode,
                            "criterion_weights": criterion_weights.model_dump(),
                            "participant_proximity_weights": participant_weights,
                            "use_adjusted_durations": payload.use_adjusted_durations,
                            "focus_user_id": payload.focus_user_id,
                            "focus_mode": effective_focus_mode,
                        }
                    ),
                    dump_json([recommendation.model_dump() for recommendation in recommendations]),
                ),
            )
    return RecommendationResponse(
        run_id=run_id,
        scenario=scenario,
        lambda_value=effective_lambda,
        effective_weights=effective_weights,
        preference_source=preference_source,
        priority_profile=payload.priority_profile,
        valid_alternatives=len(stats),
        recommendations=recommendations,
        decision_mode=decision_mode,
        priority_weights=priority_weights,
        criterion_weights=criterion_weights,
        focus_mode="participant_delta"
        if effective_scoring_mode == "criteria_delta"
        else effective_focus_mode,
        conditions=payload.conditions,
        warnings=condition_warnings(payload.conditions) + _window_warnings(scenario, trips, metrics)
        + ([] if recommendations else _no_result_reasons(dropped, blocked_people, shortest_dropped, payload, window)) + (["Manuel TL tutarları ile Google fiyat seviyeleri aynı ölçekte değildir; bu sonuçta fiyat bileşeni nötr tutuldu. Karşılaştırmak için tüm adaylara kişi başı TL tutarı girin."]
            if any(info["cost_source"] == "manual" for info in cost.values()) and any(str(info["cost_source"]).endswith("price_level") for info in cost.values()) else []),
    )
