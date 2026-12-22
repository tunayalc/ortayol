from __future__ import annotations

import time
from itertools import count
from dataclasses import dataclass, field

from ..schemas import PlaceCandidate, RouteMetric, Scenario
from ..config import get_settings
from .request_context import current_session


SESSION_TTL_SECONDS = 2 * 60 * 60
MAX_OPEN = 2  # searches one session keeps: a newer one takes the place of its oldest
MAX_SEARCHES = 100  # kept in memory for everybody together
moments = count(1)  # orders searches and members' changes without comparing clocks


@dataclass
class SessionScenarioBundle:
    scenario: Scenario
    expires_at: float
    owner: str | None = None
    candidates: list[PlaceCandidate] = field(default_factory=list)
    routes: list[RouteMetric] = field(default_factory=list)
    trips: tuple[str, set[str], dict] | None = None  # timetable trips: what they depend on, venue ids, trips
    results: dict[str, dict] = field(default_factory=dict)  # what a ballot shows about each suggested venue
    ranking: int = 0  # number of the latest ranking request
    made: int = field(default_factory=lambda: next(moments))
    route_time: str | None = None  # the meeting time Google's paid routes were asked for
    centre_moved: bool = False  # venues were searched in a quicker area than the geographic middle
    room: str | None = None  # the group whose members' starting points this search uses


_SESSION_SCENARIOS: dict[str, SessionScenarioBundle] = {}


def _now() -> float:
    return time.time()


def cleanup_expired() -> None:
    now = _now()
    expired = [
        scenario_id
        for scenario_id, bundle in _SESSION_SCENARIOS.items()
        if bundle.expires_at <= now
    ]
    for scenario_id in expired:
        _SESSION_SCENARIOS.pop(scenario_id, None)


def put_scenario(scenario: Scenario) -> None:
    ensure_capacity()
    if get_settings().production:
        # After a page reload the browser no longer knows its earlier searches and cannot delete them.
        mine = _owned()
        while mine and (len(mine) >= MAX_OPEN or len(_SESSION_SCENARIOS) >= MAX_SEARCHES):
            del _SESSION_SCENARIOS[mine.pop(0)]
    _SESSION_SCENARIOS[scenario.id] = SessionScenarioBundle(
        scenario=scenario,
        expires_at=_now() + SESSION_TTL_SECONDS - 60,
        owner=current_session.get(),
    )


def _owned() -> list[str]:
    """This session's searches, oldest first."""
    return [key for key, bundle in _SESSION_SCENARIOS.items() if bundle.owner == current_session.get()]


def ensure_capacity() -> None:
    cleanup_expired()
    if not get_settings().production:
        return
    if current_session.get() is None:
        raise ValueError("Geçerli bir oturum gereklidir.")
    if len(_SESSION_SCENARIOS) >= MAX_SEARCHES and not _owned():
        raise ValueError("Şu anda çok fazla açık arama var. Birkaç dakika sonra yeniden deneyin; yeni Google çağrısı yapılmadı.")


def _bundle(scenario_id: str) -> SessionScenarioBundle | None:
    cleanup_expired()
    bundle = _SESSION_SCENARIOS.get(scenario_id)
    if bundle is not None and get_settings().production and bundle.owner != current_session.get():
        return None
    return bundle


def delete_scenario(scenario_id: str) -> bool:
    if _bundle(scenario_id) is None:
        return False
    _SESSION_SCENARIOS.pop(scenario_id, None)
    return True


def exists(scenario_id: str) -> bool:
    """Whoever asks: the search is still in memory."""
    cleanup_expired()
    return scenario_id in _SESSION_SCENARIOS


def tie_to_room(scenario_id: str, room: str, seconds: float) -> None:
    """The search holds a copy of members' points: it goes when the first of them has to go, or with the room."""
    bundle = _bundle(scenario_id)
    if bundle is not None:
        bundle.room, bundle.expires_at = room, min(bundle.expires_at, _now() + seconds)


def forget_room(room: str) -> None:
    for key in [key for key, bundle in _SESSION_SCENARIOS.items() if bundle.room == room]:
        del _SESSION_SCENARIOS[key]


def get_scenario(scenario_id: str) -> Scenario | None:
    bundle = _bundle(scenario_id)
    if bundle is None:
        return None
    return bundle.scenario


def is_session_scenario(scenario_id: str) -> bool:
    return get_scenario(scenario_id) is not None


def list_candidates(scenario_id: str) -> list[PlaceCandidate] | None:
    bundle = _bundle(scenario_id)
    if bundle is None:
        return None
    return list(bundle.candidates)


def save_candidates(scenario_id: str, candidates: list[PlaceCandidate]) -> bool:
    bundle = _bundle(scenario_id)
    if bundle is None:
        return False
    bundle.candidates = list(candidates)
    return True


def list_routes(scenario_id: str) -> list[RouteMetric] | None:
    bundle = _bundle(scenario_id)
    if bundle is None:
        return None
    return list(bundle.routes)


def save_route(metric: RouteMetric) -> bool:
    bundle = _bundle(metric.scenario_id)
    if bundle is None:
        return False
    bundle.routes = [
        route
        for route in bundle.routes
        if not (
            route.user_id == metric.user_id
            and route.candidate_id == metric.candidate_id
        )
    ]
    bundle.routes.append(metric)
    return True


def get_trips(scenario_id: str, key: str) -> tuple[set[str], dict] | None:
    bundle = _bundle(scenario_id)
    return bundle.trips[1:] if bundle and bundle.trips and bundle.trips[0] == key else None


def made_after(scenario_id: str, moment: int) -> bool:
    bundle = _bundle(scenario_id)
    return bundle is not None and bundle.made > moment


def put_trips(scenario_id: str, key: str, candidate_ids: set[str], trips: dict) -> None:
    bundle = _bundle(scenario_id)
    if bundle is not None:
        bundle.trips = (key, candidate_ids, trips)


def start_ranking(scenario_id: str) -> int:
    """A number for this ranking request; only the latest one may store its results."""
    bundle = _bundle(scenario_id)
    if bundle is None:
        return 0
    bundle.ranking += 1
    return bundle.ranking


def put_results(scenario_id: str, results: dict[str, dict], ranking: int) -> None:
    bundle = _bundle(scenario_id)
    if bundle is not None and bundle.ranking == ranking:
        bundle.results = results


def get_results(scenario_id: str) -> dict[str, dict]:
    bundle = _bundle(scenario_id)
    return bundle.results if bundle else {}


def update_scenario(scenario: Scenario) -> None:
    """Replace the settings of a stored search; its venues and routes stay."""
    bundle = _bundle(scenario.id)
    if bundle is not None:
        bundle.scenario = scenario


def put_route_time(scenario_id: str, slot: str) -> None:
    bundle = _bundle(scenario_id)
    if bundle is not None:
        bundle.route_time = slot


def get_route_time(scenario_id: str) -> str | None:
    bundle = _bundle(scenario_id)
    return bundle.route_time if bundle else None


def put_centre_moved(scenario_id: str, moved: bool) -> None:
    bundle = _bundle(scenario_id)
    if bundle is not None:
        bundle.centre_moved = moved


def centre_moved(scenario_id: str) -> bool:
    bundle = _bundle(scenario_id)
    return bool(bundle and bundle.centre_moved)
