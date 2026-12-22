"""Which found venues get exact (paid) routes."""
from app.schemas import PlaceCandidate, Scenario, SyntheticUser, TimeWindow
from app.services import shortlist as module
from app.services.shortlist import shortlist
from app.services.transit_service import Trip


def scenario(**values):
    base = dict(id="s", city="İzmir", category="cafe", categories=["cafe"], group_size=2, travel_mode="driving", radius_m=2500, seed=1,
                users=[SyntheticUser(id="u1", label="A", lat=38.40, lng=27.10), SyntheticUser(id="u2", label="B", lat=38.40, lng=27.20)])
    return Scenario(**{**base, **values})


def place(key, lng, rating=4.5, reviews=500, category="cafe", lat=38.40):
    return category, PlaceCandidate(id=key, scenario_id="s", place_id=key, name=key, address="", category=category, rating=rating,
                                    review_count=reviews, lat=lat, lng=lng, provider="google")


def names(result):
    return [item.id for item in result]


def test_a_fair_place_beats_the_most_popular_one_next_to_one_person():
    # Google returns places by popularity: the first three are all beside person A.
    found = [place("a1", 27.10), place("a2", 27.101), place("a3", 27.102), place("middle", 27.15), place("middle2", 27.152)]
    assert set(names(shortlist(scenario(), found, ["cafe"], 3))[:2]) == {"middle", "middle2"}


def test_a_five_star_place_with_two_reviews_does_not_win_on_rating():
    found = [place("tiny", 27.15, rating=5.0, reviews=2), place("known", 27.15, rating=4.7, reviews=900),
             place("poor", 27.15, rating=3.0, reviews=900), place("poor2", 27.15, rating=3.1, reviews=900)]
    assert names(shortlist(scenario(), found, ["cafe"], 2)) == ["known", "tiny"]


def test_every_selected_category_stays_in_the_list():
    found = [place(f"c{i}", 27.15) for i in range(5)] + [place("pool", 27.18, category="billiards")]
    assert "pool" in names(shortlist(scenario(categories=["cafe", "billiards"]), found, ["cafe", "billiards"], 3))


def test_short_results_are_kept_as_they_are():
    found = [place("a", 27.10), place("b", 27.15)]
    assert names(shortlist(scenario(), found, ["cafe"], 3)) == ["a", "b"]


def test_timetable_only_groups_compare_more_venues_and_unreachable_ones_drop(monkeypatch):
    window = TimeWindow(date="2027-01-09", start="14:00", end="15:00", step_minutes=60)
    found = [place(f"v{i}", 27.12 + i / 1000) for i in range(16)]
    trips = {(user, f"v{i}"): [Trip(600 + 60 * i, 0), None] for user in ("u1", "u2") for i in range(16)}
    trips[("u2", "v0")] = [None, Trip(600, 0)]  # never both at the same time
    monkeypatch.setattr(module.transit_service, "transit_trips", lambda scenario, candidates: trips)
    chosen = names(shortlist(scenario(travel_mode="transit", time_window=window), found, ["cafe"], 3))
    assert len(chosen) == module.FREE_LEGS_LIMIT and "v0" not in chosen and chosen[0] == "v1"
    # One person who needs a paid route keeps the paid limit.
    paid = {pair: value for pair, value in trips.items() if pair[0] == "u1"}
    monkeypatch.setattr(module.transit_service, "transit_trips", lambda scenario, candidates: paid)
    assert len(shortlist(scenario(travel_mode="transit", time_window=window), found, ["cafe"], 3)) == 3
