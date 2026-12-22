"""Venues are searched where everybody arrives quickly, not always in the middle of the map."""
from datetime import date

import h3
import pytest

from app.schemas import Scenario, SyntheticUser, TimeWindow
from app.services import city_panel, search_centre, transit_service

HUB = h3.cell_to_latlng(h3.latlng_to_cell(38.46, 27.21, 8))
WINDOW = TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60)


def scenario(mode="transit", window=WINDOW, spread=0.08):
    users = [SyntheticUser(id=f"user-{i}", label=f"K{i}", lat=38.42 + i * spread / 2, lng=27.14 + i * spread) for i in range(2)]
    return Scenario(id="c", city="İzmir", category="cafe", group_size=2, travel_mode=mode, radius_m=2500, seed=1, users=users, time_window=window)


@pytest.fixture
def minutes(monkeypatch):
    """Everything takes 60 minutes; the hub takes what the test says."""
    values = {"hub": 30, "else": 60}
    monkeypatch.setattr(transit_service, "city_for", lambda points: "izmir")
    monkeypatch.setattr(city_panel, "city_service", lambda city: (date(2027, 1, 12), {h3.latlng_to_cell(*HUB, 8): 900, h3.latlng_to_cell(38.44, 27.16, 8): 5}))

    def arrive(scenario, city, user, places, arrivals):
        assert arrivals == [15 * 3600]
        return [[None if value is None else (value * 60, 0, 1) for value in (values["hub"] if abs(p.lat - HUB[0]) < 1e-6 else values["else"] for p in places)]]

    monkeypatch.setattr(transit_service, "_arrive_by", arrive)
    return values


def test_moves_to_a_clearly_quicker_area(minutes):
    assert search_centre.search_centre(scenario()) == (*HUB, True)
    minutes["hub"] = 56  # less than ten percent better: stay in the middle
    assert search_centre.search_centre(scenario())[2] is False
    minutes.update({"hub": 80, "else": None})  # nobody reaches the geographic middle
    assert search_centre.search_centre(scenario()) == (*HUB, True)
    minutes["hub"] = None
    assert search_centre.search_centre(scenario())[2] is False


def test_stays_in_the_middle_without_a_window_riders_or_distance(minutes):
    for case in (scenario(window=None), scenario(mode="driving"), scenario(spread=0.005)):
        assert search_centre.search_centre(case)[2] is False


def test_a_refused_second_place_search_is_no_error(monkeypatch):
    """The quicker area had nothing suitable and the daily limit is reached: "no venue", not "limit reached"."""
    import asyncio

    from app.config import get_settings
    from app.services import google_maps, session_store
    from app.services.google_usage import GoogleUsageBlocked

    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "test-key")
    get_settings.cache_clear()
    place = scenario().model_copy(update={"id": "limit"})
    session_store.put_scenario(place)
    asked, allowed = [], [True, False]

    def capacity(_):
        if not allowed.pop(0):
            raise GoogleUsageBlocked("limit")

    async def nothing(scenario, centre, radius):
        asked.append(centre)
        return [], {}

    monkeypatch.setattr(google_maps, "ensure_operation_capacity", capacity)
    monkeypatch.setattr(google_maps, "_find_places", nothing)
    monkeypatch.setattr(google_maps, "search_centre", lambda scenario: (*HUB, True))
    try:
        assert asyncio.run(google_maps.search_candidates("limit", 3, None)) == [] and asked == [HUB]
    finally:
        get_settings.cache_clear()
