"""Nobody is sent to a place that is closed at the suggested time."""
from app.schemas import PlaceCandidate, RecommendationRequest, TimeWindow
from app.services import session_store, transit_service
from app.services.opening_hours import from_google, hours_text, is_open, open_sometime
from app.services.scoring import recommend

from test_time_window import db, fake_trips, seed  # noqa: F401


def place(periods):
    return PlaceCandidate(id="p", scenario_id="s", place_id="p", name="P", address="", category="cafe", rating=4, review_count=1,
                          lat=38.4, lng=27.1, provider="google", opening=from_google({"regularOpeningHours": {"periods": periods}} if periods else {}))


def at(day, hour, minute=0):
    return {"day": day, "hour": hour, "minute": minute}


def test_reading_and_checking_hours():
    # Google counts days from Sunday = 0. Saturday 10:00-02:00, Sunday closed, Monday 09:00-17:30.
    cafe = place([{"open": at(6, 10), "close": at(0, 2)}, {"open": at(1, 9), "close": at(1, 17, 30)}])
    saturday, sunday, monday = "2027-01-09", "2027-01-10", "2027-01-11"
    assert is_open(cafe, saturday, "10:00") and is_open(cafe, saturday, "23:30") and not is_open(cafe, saturday, "09:30")
    assert is_open(cafe, sunday, "00:30") and not is_open(cafe, sunday, "01:30") and not is_open(cafe, sunday, "12:00")
    assert is_open(cafe, monday, "16:30") and not is_open(cafe, monday, "17:00")  # closes within the hour
    assert [hours_text(cafe, day) for day in (saturday, sunday, monday)] == ["10:00–02:00", "O gün kapalı", "09:00–17:30"]
    always = place([{"open": at(0, 0)}])
    assert is_open(always, sunday, "03:00") and hours_text(always, sunday) == "24 saat açık"
    unknown = place(None)
    assert unknown.opening is None and is_open(unknown, sunday, "03:00") and hours_text(unknown, sunday) == "Çalışma saati bilinmiyor"
    assert from_google({"regularOpeningHours": {"periods": [{"open": {"day": 9}}]}}) is None
    assert not open_sometime(cafe, TimeWindow(date=sunday, start="12:00", end="18:00"))


def test_suggested_time_is_an_open_hour(db, monkeypatch):  # noqa: F811
    window = TimeWindow(date="2027-01-09", start="18:00", end="21:00", step_minutes=60)
    _, candidates = seed(window)
    early = place([{"open": at(6, 9), "close": at(6, 20)}]).opening
    session_store.save_candidates("w1", [candidates[0].model_copy(update={"opening": early}), candidates[1]])
    fake = fake_trips(window, {("user-1", "a"): [50, 45, 20, 10], ("user-1", "b"): [50, 45, 20, 10]})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    result = recommend(RecommendationRequest(scenario_id="w1", k=3))
    found = {item.candidate.id: (item.meeting_time[-5:], item.opening_hours) for item in result.recommendations}
    assert found == {"a": ("19:00", "09:00–20:00"), "b": ("21:00", "Çalışma saati bilinmiyor")}
    closed = place([{"open": at(1, 9), "close": at(1, 17)}]).opening
    session_store.save_candidates("w1", [item.model_copy(update={"opening": closed}) for item in candidates])
    empty = recommend(RecommendationRequest(scenario_id="w1", k=3))
    assert empty.recommendations == [] and any("2 mekân Google'daki çalışma saatlerine göre 18:00–21:00 arasında kapalı" in text for text in empty.warnings)


def test_hours_split_at_midnight_are_one_period():
    daily = place([{"open": at(day, 0), "close": at((day + 1) % 7, 0)} for day in range(7)])
    assert is_open(daily, "2027-01-12", "23:30") and hours_text(daily, "2027-01-12") == "24 saat açık"
    weekdays = place([{"open": at(1, 0), "close": at(6, 0)}])  # Monday 00:00 to Saturday 00:00
    assert hours_text(weekdays, "2027-01-12") == "24 saat açık" and hours_text(weekdays, "2027-01-09") == "O gün kapalı"
    weekend = place([{"open": at(0, 18), "close": at(1, 0)}, {"open": at(1, 0), "close": at(1, 14)}])  # Sunday 18:00 to Monday 14:00
    assert is_open(weekend, "2027-01-11", "00:30") and is_open(weekend, "2027-01-10", "23:30")
    assert hours_text(weekend, "2027-01-10") == "18:00–00:00" and hours_text(weekend, "2027-01-11") == "00:00–14:00"


def test_comparison_leaves_out_places_closed_at_the_meeting_time(db, monkeypatch):  # noqa: F811
    from app.schemas import ExperimentRequest
    from app.services.experiments import run_experiment

    window = TimeWindow(date="2027-01-09", start="18:00", end="21:00", step_minutes=60)
    places = [(key, 38.4370 + index / 500, 27.1430) for index, key in enumerate("abcd")]
    _, candidates = seed(window, places=places)
    late = place([{"open": at(6, 20), "close": at(0, 3)}]).opening
    session_store.save_candidates("w1", [candidates[0].model_copy(update={"opening": late}), *candidates[1:]])
    fake = fake_trips(window, {("user-1", key): [20, 50, 50, 50] for key in "abcd"})
    monkeypatch.setattr(transit_service, "transit_trips", lambda scenario, candidates: fake)
    report = run_experiment(ExperimentRequest(scenario_id="w1"))
    assert all(item.candidate_name != "a" for item in report.baselines)
