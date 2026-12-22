"""Pick which found venues get exact routes.

A Google place search costs the same for 1 or 20 results, but every exact route costs a call. So all
results are compared with free estimates first (timetable trips where the city has them, distance and
typical speed otherwise) and only the most promising ones go on. Without this step the exact
comparison would only ever see the few most popular places, however far they are for someone.
"""
from __future__ import annotations

import statistics

from ..schemas import PlaceCandidate, Scenario, TimeWindow
from . import transit_service
from .geo import haversine_m, synthetic_duration_seconds
from .opening_hours import is_open
from .places_catalog import balanced

FREE_LEGS_LIMIT = 12  # when no leg needs a paid route, compare this many venues exactly


def longest_trips(scenario: Scenario, candidates: list[PlaceCandidate]) -> tuple[list[float], bool]:
    """Estimated minutes of the longest trip per venue at its best meeting time; and whether every leg is free."""
    trips = transit_service.transit_trips(scenario, candidates)
    free = bool(candidates) and all((user.id, item.id) in trips for user in scenario.users for item in candidates)
    times = scenario.time_window.slots() if trips else [None]
    now = transit_service.seconds_into(scenario.time_window.date) if trips else 0.0
    longest = []
    for item in candidates:
        per_slot = []
        for slot, time in enumerate(times):
            if time and not is_open(item, scenario.time_window.date, time):
                continue
            legs, leave = [], []
            for user in scenario.users:
                options = trips.get((user.id, item.id))
                if options is None:
                    legs.append(synthetic_duration_seconds(haversine_m(user.lat, user.lng, item.lat, item.lng),
                                                           user.travel_mode or scenario.travel_mode))
                else:
                    legs.append(options[slot].seconds if options[slot] else None)
                if time and legs[-1] is not None:
                    leave.append(options[slot].depart if options else TimeWindow.minutes(time) * 60 - legs[-1])
            if None not in legs and not (time and transit_service.too_late(min(leave), now)):
                per_slot.append(max(legs) / 60)
        longest.append(min(per_slot) if per_slot else float("inf"))
    return longest, free


def shortlist(scenario: Scenario, matched: list[tuple[str, PlaceCandidate]], categories: list[str], limit: int) -> list[PlaceCandidate]:
    """Up to ``limit`` venues, balanced over the categories, best estimated trade-off first."""
    if len(matched) <= limit:
        return balanced(matched, categories, limit)  # type: ignore[return-value]
    candidates = [item for _, item in matched]
    longest, free = longest_trips(scenario, candidates)
    known = [value for value in longest if value != float("inf")]
    if not known:
        return balanced(matched, categories, limit)  # type: ignore[return-value]
    # A venue rated by three people says little: pull small samples towards the average rating.
    rated = [item.rating for item in candidates if item.rating] or [0.0]
    average = statistics.fmean(rated)
    ratings = [(item.rating * item.review_count + average * 50) / (item.review_count + 50) for item in candidates]
    shortest, best = max(min(known), 1.0), max(max(ratings), 0.1)
    value = [0.5 * shortest / max(minutes, 1.0) + 0.5 * rating / best for minutes, rating in zip(longest, ratings)]
    order = sorted(range(len(matched)), key=lambda index: value[index], reverse=True)
    reachable = [matched[index] for index in order if longest[index] != float("inf")]
    return balanced(reachable, categories, max(limit, FREE_LEGS_LIMIT) if free else limit)  # type: ignore[return-value]
