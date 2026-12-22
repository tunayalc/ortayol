"""Meeting-time windows: best time per venue, crowd hints and the İzmir timetable."""
import sys
from pathlib import Path

import pytest

sys.path.append(str(Path(__file__).resolve().parents[1]))

from app.config import get_settings
from app.db import init_db
from app.schemas import (MobilityPreferences, PlaceCandidate, RecommendationRequest, RouteMetric, Scenario,
                         SyntheticUser, TimeWindow)
from app.services import session_store, transit_service
from app.services.scoring import _window_warnings, recommend

REAL_GTFS = Path(__file__).resolve().parents[2] / "output" / "gtfs"


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'window.db'}")
    get_settings.cache_clear()
    init_db()
    transit_service._networks.clear()
    yield


def seed(window, scenario_id="w1", users=None, places=None):
    users = users or [SyntheticUser(id="user-1", label="Ayşe", lat=38.4189, lng=27.1287, travel_mode="transit"),
                      SyntheticUser(id="user-2", label="Mert", lat=38.4622, lng=27.2167, travel_mode="driving")]
    places = places or [("a", 38.4370, 27.1430), ("b", 38.4602, 27.1092)]
    session_store.put_scenario(Scenario(id=scenario_id, city="İzmir", category="cafe", categories=["cafe"],
                                        group_size=len(users), travel_mode="driving", radius_m=2500, seed=1, users=users,
                                        session_only=True, input_mode="link", time_window=window))
    candidates = [PlaceCandidate(id=key, scenario_id=scenario_id, place_id=key, name=key, address="A", category="cafe",
                                 rating=4.5, review_count=10, lat=lat, lng=lng, provider="synthetic", price_level=2)
                  for key, lat, lng in places]
    session_store.save_candidates(scenario_id, candidates)
    for candidate in candidates:
        for user in users:
            session_store.save_route(RouteMetric(id=f"{candidate.id}-{user.id}", scenario_id=scenario_id, user_id=user.id,
                                                 candidate_id=candidate.id, duration_seconds=20 * 60, distance_meters=5000,
                                                 provider="synthetic"))
    return users, candidates


def fake_trips(window, minutes):
    slots = transit_service.slot_seconds(window)
    return {pair: [transit_service.Trip(value * 60, slot - value * 60) if value is not None else None
                   for value, slot in zip(values, slots)] for pair, values in minutes.items()}


def test_time_window_validation():
    assert TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60).slots() == ["14:00", "15:00", "16:00"]
    with pytest.raises(ValueError):
        TimeWindow(date="2027-01-09", start="16:00", end="14:00")
    with pytest.raises(ValueError):
        TimeWindow(date="2027-01-09", start="06:00", end="23:00", step_minutes=15)  # too many options


def test_best_time_is_picked_per_venue_and_unreachable_times_skipped(db, monkeypatch):
    window = TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60)
    seed(window)
    # Transit to "a": slow at 14:00, quick at 15:00, no service at 16:00; to "b": always 40 minutes.
    fake = fake_trips(window, {("user-1", "a"): [50, 18, None], ("user-1", "b"): [40] * 3})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    result = recommend(RecommendationRequest(scenario_id="w1", k=3, mobility=MobilityPreferences(fairness=50)))
    first = result.recommendations[0]
    assert first.candidate.id == "a" and first.meeting_time == "Cumartesi 9 Ocak, 15:00"
    assert {row.user_id: row.raw_duration_minutes for row in first.per_user} == {"user-1": 18.0, "user-2": 20.0}
    assert [item.candidate.id for item in result.recommendations] == ["a", "b"]  # one option per venue
    # 15:00 is when they meet, so everyone is told when to leave: 18 and 20 minutes earlier (rounded down).
    assert {row.user_id: row.leave_at for row in first.per_user} == {"user-1": "14:40", "user-2": "14:40"}
    assert [(option.time, option.longest_minutes) for option in first.time_options] == [
        ("14:00", 50.0), ("15:00", 20.0), ("16:00", None)]
    assert any("buluşma saatinde orada olacak" in warning for warning in result.warnings)


def test_crowded_hours_can_be_avoided(db, monkeypatch):
    window = TimeWindow(date="2027-01-11", start="08:00", end="11:00", step_minutes=60)  # a Monday
    seed(window)
    fake = fake_trips(window, {("user-1", "a"): [20, 21, 22, 23], ("user-1", "b"): [60] * 4})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    eager = recommend(RecommendationRequest(scenario_id="w1", k=1))
    calm = recommend(RecommendationRequest(scenario_id="w1", k=1, mobility=MobilityPreferences(avoid_crowds=True)))
    assert eager.recommendations[0].crowd_level == "Yoğun" and eager.recommendations[0].meeting_time.endswith("08:00")
    assert calm.recommendations[0].crowd_level == "Sakin"


def test_the_best_time_is_suggested_without_touching_any_priority(db, monkeypatch):
    window = TimeWindow(date="2027-01-09", start="14:00", end="17:00", step_minutes=60)
    seed(window)
    fake = fake_trips(window, {("user-1", "a"): [55, 40, 25, 40], ("user-1", "b"): [30, 45, 45, 45]})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    result = recommend(RecommendationRequest(scenario_id="w1", k=3))
    assert {item.candidate.id: item.meeting_time[-5:] for item in result.recommendations} == {"a": "16:00", "b": "14:00"}
    assert result.valid_alternatives == 2


def test_an_empty_list_names_its_cause(db, monkeypatch):
    window = TimeWindow(date="2027-01-09", start="01:00", end="03:00", step_minutes=60)
    seed(window)
    fake = {("user-1", key): [None] * 3 for key in ("a", "b")}
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    night = recommend(RecommendationRequest(scenario_id="w1", k=3))
    assert night.recommendations == [] and any("01:00–03:00 arasında Ayşe için toplu taşıma seferi bulunamadı" in text for text in night.warnings)
    fake = fake_trips(window, {("user-1", key): [30, 35, 40] for key in ("a", "b")})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    short = recommend(RecommendationRequest(scenario_id="w1", k=3, max_duration_minutes=10))
    assert any("en kısa seçenekte en uzun yol 30 dk" in text for text in short.warnings)
    strict = recommend(RecommendationRequest(scenario_id="w1", k=3, min_rating=5))
    assert any("2 mekân en az 5 puan koşuluna uymadı" in text for text in strict.warnings)


def test_comparison_uses_the_suggested_time_and_priorities(db, monkeypatch):
    from app.schemas import ExperimentRequest
    from app.services.experiments import run_experiment

    window = TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60)
    seed(window, places=[("a", 38.4370, 27.1430), ("b", 38.4602, 27.1092), ("c", 38.4400, 27.1500)])
    fake = fake_trips(window, {("user-1", "a"): [90, 25, 90], ("user-1", "b"): [80, 70, 80], ("user-1", "c"): [60, 50, 60]})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    mobility = MobilityPreferences(fairness=70)
    top = recommend(RecommendationRequest(scenario_id="w1", k=3, mobility=mobility)).recommendations[0]
    report = run_experiment(ExperimentRequest(scenario_id="w1", mobility=mobility))
    model = report.baselines[0]
    assert (model.candidate_name, model.t_max_minutes) == (top.candidate.name, top.t_max_minutes) == ("a", 25)
    assert min(item.t_max_minutes for item in report.baselines) == 25


def test_passed_times_are_not_offered(monkeypatch):
    from datetime import datetime

    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: datetime(2027, 1, 9, 15, 20))
    window = lambda day, start="14:00", end="19:00": TimeWindow(date=day, start=start, end=end, step_minutes=30)
    assert transit_service.upcoming(window("2027-01-10")).start == "14:00"
    assert transit_service.upcoming(window("2027-01-09")).slots()[0] == "16:00"
    assert transit_service.upcoming(window("2027-01-09", "14:00", "16:00")).slots()[0] == "16:00"
    for day, start, end in (("2027-01-08", "14:00", "19:00"), ("2027-01-09", "13:00", "15:00"), ("2027-06-01", "14:00", "19:00")):
        with pytest.raises(ValueError):
            transit_service.upcoming(window(day, start, end))


def test_window_mistakes_are_explained_in_turkish():
    from fastapi.testclient import TestClient

    from app.main import create_app

    body = {"city": "İzmir", "time_window": {"date": "2027-01-09", "start": "19:00", "end": "14:00"}}
    with TestClient(create_app()) as client:
        reply = client.post("/scenarios", json=body)
        assert reply.status_code == 422 and reply.json()["detail"].startswith("Bitiş saati başlangıçtan sonra olmalı.")
        body["time_window"] = {"date": "2027-02-31", "start": "14:00", "end": "19:00"}
        assert client.post("/scenarios", json=body).json()["detail"] == "Buluşma günü geçerli bir tarih olmalı."


def test_night_window_is_not_answered_with_a_daytime_trip(db, monkeypatch):
    """The timetable covers both places, but nothing runs at night: no Google call, no made-up time."""
    window = TimeWindow(date="2027-01-09", start="02:00", end="04:00", step_minutes=60)
    _, candidates = seed(window)
    scenario = session_store.get_scenario("w1")
    monkeypatch.setattr(transit_service, "city_for", lambda points: "izmir")
    monkeypatch.setattr(transit_service, "_arrive_by", lambda scenario, city, user, places, arrivals:
                        [[(1800, 13 * 3600) if at == transit_service.DAYTIME and place.id == "a" else None for place in places] for at in arrivals])
    trips = transit_service.transit_trips(scenario, candidates)
    assert trips == {("user-1", "a"): [None] * 3}  # "b" is not covered at all, so another source may answer


def test_window_outside_covered_cities_says_so(db):
    window = TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60)
    seed(window, users=[SyntheticUser(id="user-1", label="A", lat=39.92, lng=32.85, travel_mode="transit"),
                        SyntheticUser(id="user-2", label="B", lat=39.93, lng=32.86, travel_mode="driving")],
         places=[("a", 39.925, 32.855), ("b", 39.926, 32.857)])
    result = recommend(RecommendationRequest(scenario_id="w1", k=3))
    assert all(item.meeting_time is None for item in result.recommendations)
    assert any("yalnızca açık sefer verisi olan şehirlerde" in warning for warning in result.warnings)
    drivers = Scenario(**{**session_store.get_scenario("w1").model_dump(), "id": "w2", "travel_mode": "driving",
                          "users": [{"id": f"user-{i}", "label": "A", "lat": 38.42, "lng": 27.14} for i in (1, 2)]})
    assert "toplu taşıma kullanan olmadığı için" in _window_warnings(drivers, {}, [])[0]


def test_crowd_and_label_helpers():
    assert transit_service.crowd_level("2027-01-11", "08:30") == "Yoğun"
    assert transit_service.crowd_level("2027-01-09", "15:00") == "Orta"
    assert transit_service.crowd_level("2027-01-09", "21:00") == "Sakin"
    assert transit_service.meeting_label("2027-01-10", "18:30") == "Pazar 10 Ocak, 18:30"


def test_only_the_latest_ranking_is_kept_for_the_room(db, monkeypatch):
    """A slow answer for an earlier choice must not replace what the host sees now."""
    window = TimeWindow(date="2027-01-09", start="14:00", end="16:00", step_minutes=60)
    seed(window)
    fake = fake_trips(window, {("user-1", "a"): [50, 18, None], ("user-1", "b"): [40] * 3})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    slow = session_store.start_ranking("w1")
    recommend(RecommendationRequest(scenario_id="w1", k=2))
    shown = session_store.get_results("w1")
    assert shown["a"]["meeting_at"] == "2027-01-09T15:00" and shown["b"]["meeting_at"].startswith("2027-01-09T1")
    session_store.put_results("w1", {"a": {"meeting_time": "old"}}, slow)
    assert session_store.get_results("w1") == shown


@pytest.mark.skipif(not (REAL_GTFS / "izmir" / "bus-eshot-gtfs.zip").exists(), reason="real İzmir GTFS not downloaded")
def test_real_izmir_timetable_changes_with_the_meeting_time(db, monkeypatch):
    monkeypatch.setenv("TRANSIT_DATA_DIR", str(REAL_GTFS))
    get_settings.cache_clear()
    window = TimeWindow(date="2027-01-09", start="06:00", end="21:00", step_minutes=60)
    users, candidates = seed(window)
    scenario = session_store.get_scenario("w1")
    trips = transit_service.transit_trips(scenario, candidates)
    assert set(trips) == {("user-1", "a"), ("user-1", "b")}  # only the transit user
    for slot, trip in zip(transit_service.slot_seconds(window), trips[("user-1", "a")]):
        assert trip is None or slot - 3600 <= trip.depart + trip.seconds <= slot  # there by the meeting time
    values = [trip.seconds for trip in trips[("user-1", "a")] if trip]
    assert values and len(set(values)) > 1  # the timetable makes some hours better than others
    assert transit_service.transit_trips(scenario, candidates) is trips  # kept for the next re-ranking
    result = recommend(RecommendationRequest(scenario_id="w1", k=2))
    assert result.recommendations[0].meeting_time.startswith("Cumartesi 9 Ocak")
    assert any("vapur" in text.lower() and "hesaba katılmadı" in text for text in result.warnings)


def test_another_window_reuses_the_found_venues(db, monkeypatch):
    first = TimeWindow(date="2099-01-10", start="14:00", end="15:00", step_minutes=60)
    monkeypatch.setattr(transit_service, "upcoming", lambda window: window)
    seed(first)
    later = TimeWindow(date="2099-01-10", start="18:00", end="19:00", step_minutes=60)
    asked = []

    def trips(scenario, candidates):
        asked.append(scenario.time_window)
        return fake_trips(scenario.time_window, {("user-1", key): [30, 20] for key in ("a", "b")})

    monkeypatch.setattr(transit_service, "transit_trips", trips)
    assert recommend(RecommendationRequest(scenario_id="w1", k=1)).recommendations[0].meeting_time.endswith("15:00")
    moved = recommend(RecommendationRequest(scenario_id="w1", k=1, time_window=later))
    assert moved.recommendations[0].meeting_time.endswith("19:00") and moved.scenario.time_window == later
    assert session_store.get_scenario("w1").time_window == later and asked[-1] == later
    assert len(session_store.list_candidates("w1")) == 2  # nothing was searched again


def test_walking_leg_has_no_emissions_and_reason_names_the_gain(db, monkeypatch):
    window = TimeWindow(date="2027-01-09", start="14:00", end="15:00", step_minutes=60)
    seed(window)
    fake = {("user-1", key): [transit_service.Trip(2400, 0, 2), transit_service.Trip(1200, 0, 0)] for key in ("a", "b")}
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    top = recommend(RecommendationRequest(scenario_id="w1", k=1)).recommendations[0]
    rider = next(row for row in top.per_user if row.user_id == "user-1")
    assert rider.rides == 0 and rider.co2_kg == 0
    assert top.time_reason == "Denenen saatler içinde en uzun yolculuk bu saatte en kısa: 20 dk (14:00 için 40 dk)."


def test_google_is_asked_for_the_middle_of_the_window(monkeypatch):
    from datetime import datetime

    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: datetime(2027, 1, 9, 12, 0))
    scenario = Scenario(id="g", city="Ankara", category="cafe", group_size=2, travel_mode="driving", radius_m=2500, seed=1, users=[],
                        time_window=TimeWindow(date="2027-01-09", start="14:00", end="18:00", step_minutes=60))
    times = transit_service.google_times(scenario, 10_000)
    assert times["transit"] == {"arrivalTime": "2027-01-09T16:00:00+03:00"}
    assert "2027-01-09T15:" in times["driving"]["departureTime"] and "walking" not in times
    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: datetime(2027, 1, 9, 15, 55))
    assert "driving" not in transit_service.google_times(scenario, 10_000)  # already in the past
    assert transit_service.google_times(scenario.model_copy(update={"time_window": None}), 10_000) == {}


def test_times_that_need_an_earlier_departure_are_skipped(db, monkeypatch):
    """Meeting today: nobody is told to leave before now, also when only the priorities change later."""
    from datetime import datetime

    clock = {"now": datetime(2027, 1, 9, 14, 0)}
    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: clock["now"])
    window = TimeWindow(date="2027-01-09", start="14:30", end="16:30", step_minutes=60)
    seed(window)
    fake = fake_trips(window, {("user-1", "a"): [31, 35, 60], ("user-1", "b"): [31, 35, 60]})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    ask = lambda: recommend(RecommendationRequest(scenario_id="w1", k=2))
    first = ask().recommendations[0]
    assert first.meeting_time.endswith("15:30") and [option.longest_minutes for option in first.time_options] == [None, 35.0, 60.0]
    clock["now"] = datetime(2027, 1, 9, 15, 0)
    later = ask().recommendations[0]
    assert later.meeting_time.endswith("16:30")
    assert later.time_reason == "Bu mekân için uyan tek saat bu; diğer saatlerde yetişmek için yola çıkma zamanı geçti."
    clock["now"] = datetime(2027, 1, 9, 15, 45)
    empty = ask()
    assert empty.recommendations == [] and any("yola çıkma zamanı geçti" in text for text in empty.warnings)
    clock["now"] = datetime(2027, 1, 9, 16, 45)
    with pytest.raises(ValueError, match="bugün için geçti"):
        ask()


def test_another_day_never_reuses_the_old_timetable(db, monkeypatch):
    """Someone without service on the new day is not given the earlier day's bus time."""
    window = TimeWindow(date="2027-01-09", start="14:00", end="15:00", step_minutes=60)
    users = [SyntheticUser(id=f"user-{i}", label=name, lat=38.42, lng=27.13, travel_mode="transit") for i, name in ((1, "Ayşe"), (2, "Mert"))]
    seed(window, users=users)
    for metric in session_store.list_routes("w1"):
        session_store.save_route(metric.model_copy(update={"provider": "gtfs"}))
    sunday = TimeWindow(date="2027-01-10", start="14:00", end="15:00", step_minutes=60)
    mert = fake_trips(sunday, {("user-2", key): [20, 20] for key in ("a", "b")})
    for trips in (mert, {}):  # Ayşe has no stop that day; then: no timetable at all
        monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: trips)
        result = recommend(RecommendationRequest(scenario_id="w1", k=2, time_window=sunday))
        assert result.recommendations == [] and not any("Google'dan alındı" in text for text in result.warnings)
        assert any("Ayşe" in text and "toplu taşıma seferi bulunamadı" in text for text in result.warnings)


def test_time_reason_says_only_what_was_compared():
    from app.services.scoring import _time_reason

    assert _time_reason({"19:00": 30}, "19:00", set()) is None  # one time asked for, nothing to explain
    assert _time_reason({"18:00": 30}, "18:00", {"closed"}) == "Bu mekân için uyan tek saat bu; diğer saatlerde mekân kapalı."
    text = _time_reason({"18:00": 40, "19:00": 42, "20:00": 41}, "19:00", set())
    assert text.startswith("En uzun yolculuk bu saatte 42 dk, 18:00 için 40 dk.")
    assert "en kısa" not in _time_reason({"19:00": 52.5, "20:00": 52.7, "21:00": 70}, "20:00", set())
    # The apps print 28.47 as 29 (through 28.5): the sentence says the same number.
    assert "bu saatte en kısa: 29 dk (15:30 için 35 dk)" in _time_reason({"16:30": 28.47, "15:30": 34.6}, "16:30", set())


def test_the_gap_between_people_fits_the_minutes_shown(db):
    from app.services.scoring import shown_minutes

    assert [shown_minutes(value) for value in (14.44, 14.45, 14.5, 15.5, 28.47)] == [14, 14, 15, 16, 29]
    _, places = seed(None)
    for place in places:  # 14.6 and 18.4 minutes: printed as 15 and 18, so the gap is 3, not 3.8
        for user, seconds in (("user-1", 876), ("user-2", 1104)):
            session_store.save_route(RouteMetric(id=f"{place.id}-{user}", scenario_id="w1", user_id=user, candidate_id=place.id,
                                                 duration_seconds=seconds, distance_meters=5000, provider="synthetic"))
    for item in recommend(RecommendationRequest(scenario_id="w1", k=2)).recommendations:
        assert sorted(shown_minutes(row.raw_duration_minutes) for row in item.per_user) == [15, 18]
        assert item.fairness.spread_minutes == 3


def test_after_midnight_people_travel_with_the_evening_before(db, monkeypatch):
    from datetime import date

    window = TimeWindow(date="2027-01-09", start="00:30", end="00:45", step_minutes=60)
    users, candidates = seed(window)
    asked = []

    def on(scenario, city, user, places, arrivals, day):
        asked.append((day, arrivals))
        return [[(1500, at - 1500, 1) for _ in places] for at in arrivals] if day == date(2027, 1, 8) else None

    monkeypatch.setattr(transit_service, "_arrive_on", on)
    rows = transit_service._arrive_by(session_store.get_scenario("w1"), "izmir", users[0], candidates, [1800])
    assert rows == [[(1500, 300, 1)] * 2] and asked == [(date(2027, 1, 9), [1800]), (date(2027, 1, 8), [88200])]
    assert transit_service.clock(-600) == "23:50"
