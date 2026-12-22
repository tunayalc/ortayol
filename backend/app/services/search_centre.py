"""Where to look for venues: the place everybody reaches quickly, not the middle of the map.

The geographic midpoint of a group can be a bad meeting area: across the bay, or far from any metro
line. For groups that travel by timetable, the well-served areas between the people are compared by
real travel time first. It costs no Google call, and the midpoint stays when moving gains little.
"""
from __future__ import annotations

import statistics

import h3

from ..schemas import PlaceCandidate, Scenario
from . import city_panel, transit_service
from .geo import centroid, haversine_m, synthetic_duration_seconds

MAX_AREAS = 40
AREA_RESOLUTION = 7  # ~5 km2: one area is represented by its busiest cell
MIN_GAIN = 0.10


def search_centre(scenario: Scenario) -> tuple[float, float, bool]:
    """``(lat, lng, moved)``; the geographic midpoint unless a clearly quicker area exists."""
    lat, lng = centroid(scenario.users)
    window = scenario.time_window
    if window is None or not transit_service.riders(scenario):
        return lat, lng, False
    city = transit_service.city_for([(user.lat, user.lng) for user in scenario.users] + [(lat, lng)])
    service = city_panel.city_service(city) if city else None
    if service is None:
        return lat, lng, False
    reach = max(haversine_m(lat, lng, user.lat, user.lng) for user in scenario.users)
    if reach < 1500:  # neighbours: any place around the middle is close to everyone
        return lat, lng, False
    busiest: dict[str, tuple[int, float, float]] = {}
    for cell, trips in service[1].items():
        point = h3.cell_to_latlng(cell)
        if trips >= city_panel.GOOD_TRIPS and haversine_m(lat, lng, *point) <= reach:
            area = h3.cell_to_parent(cell, AREA_RESOLUTION)
            busiest[area] = max(busiest.get(area, (0, 0.0, 0.0)), (trips, *point))
    farthest = lambda area: max(haversine_m(area[1], area[2], user.lat, user.lng) for user in scenario.users)
    points = [(lat, lng)] + [(area[1], area[2]) for area in sorted(busiest.values(), key=farthest)[:MAX_AREAS]]
    costs = _travel_costs(scenario, city, points)
    best = min(range(len(points)), key=lambda index: costs[index])
    if costs[best] < costs[0] * (1 - MIN_GAIN):
        return *points[best], True
    return lat, lng, False


def _travel_costs(scenario: Scenario, city: str, points: list[tuple[float, float]]) -> list[float]:
    """Longest trip plus half the average (minutes) at the middle of the window; infinite when someone cannot get there."""
    places = [PlaceCandidate(id=str(index), scenario_id=scenario.id, place_id="", name="-", address="", category="cafe", rating=0,
                             review_count=0, lat=lat, lng=lng, provider="area") for index, (lat, lng) in enumerate(points)]
    arrive = transit_service.slot_seconds(scenario.time_window)[len(scenario.time_window.slots()) // 2]
    legs: list[list[float]] = [[] for _ in points]
    for user in scenario.users:
        mode = user.travel_mode or scenario.travel_mode
        rows = transit_service._arrive_by(scenario, city, user, places, [arrive]) if mode == "transit" else None
        for index, (lat, lng) in enumerate(points):
            if rows is None:  # not a rider, or no stop near this person: compare by distance
                legs[index].append(synthetic_duration_seconds(haversine_m(user.lat, user.lng, lat, lng), mode) / 60)
            else:
                legs[index].append(rows[0][index][0] / 60 if rows[0][index] else float("inf"))
    return [max(minutes) + 0.5 * statistics.fmean(minutes) for minutes in legs]
