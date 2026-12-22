"""Fairness, carbon, accessibility and the anonymous city panel."""
import sys
from pathlib import Path

import pytest

sys.path.append(str(Path(__file__).resolve().parents[1]))

from app.config import get_settings
from app.db import get_conn, init_db
from app.schemas import (AccessibilityInfo, MobilityPreferences, PlaceCandidate, RecommendationRequest, RouteMetric,
                         Scenario, SyntheticUser, UserConditions)
from app.services import city_panel, session_store
from app.services.google_maps import accessibility_from_google
from app.services.scoring import jain_index, fairness_label, recommend


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'mobility.db'}")
    get_settings.cache_clear()
    init_db()
    city_panel._recorded.clear()
    yield


def seed(scenario_id="m1", *, accessible=False, modes=("driving", "transit"), input_mode="link", access=(True, True, True)):
    users = [SyntheticUser(id=f"user-{i + 1}", label=f"K{i + 1}", lat=38.42 + i / 100, lng=27.14, travel_mode=mode)
             for i, mode in enumerate(modes)]
    session_store.put_scenario(Scenario(id=scenario_id, city="İzmir", category="cafe", categories=["cafe"],
                                        group_size=len(users), travel_mode="driving", radius_m=2500, seed=1,
                                        users=users, session_only=True, input_mode=input_mode, accessible=accessible))
    # near: fast but unequal and long car trip; fair: equal trips; green: short car leg, long transit leg
    specs = {"near": ([5, 25], [12_000, 3_000]), "fair": ([14, 15], [6_000, 6_000]), "green": ([20, 20], [1_000, 9_000])}
    candidates = []
    for index, (key, (minutes, meters)) in enumerate(specs.items()):
        candidate = PlaceCandidate(id=key, scenario_id=scenario_id, place_id=f"p-{key}", name=key, address="A",
                                   category="cafe", rating=4.5, review_count=100, lat=38.43 + index / 1000, lng=27.15,
                                   provider="synthetic", price_level=2,
                                   accessibility=AccessibilityInfo(wheelchair_entrance=access[index]))
        candidates.append(candidate)
        for user, minute, meter in zip(users, minutes, meters):
            session_store.save_route(RouteMetric(id=f"{key}-{user.id}", scenario_id=scenario_id, user_id=user.id,
                                                 candidate_id=key, duration_seconds=minute * 60,
                                                 distance_meters=meter, provider="synthetic"))
    session_store.save_candidates(scenario_id, candidates)
    return users


def test_jain_index_and_labels():
    assert jain_index([10, 10, 10]) == 1
    assert round(jain_index([5, 25]), 3) == 0.692
    assert jain_index([]) == 1 and jain_index([0, 0]) == 1
    assert fairness_label(1, 3) == "Çok adil" and fairness_label(0.9, 20) == "Adil" and fairness_label(0.6, 30) == "Dengesiz"
    # 76 and 169 minutes: a high index, but one person travels an hour and a half longer.
    assert fairness_label(jain_index([76, 103, 136, 169]), 93) == "Dengesiz"


def test_every_result_carries_fairness_and_carbon(db):
    seed()
    result = recommend(RecommendationRequest(scenario_id="m1", k=3))
    by_name = {item.candidate.name: item for item in result.recommendations}
    assert by_name["fair"].fairness.label == "Çok adil" and by_name["near"].fairness.label == "Dengesiz"
    near = by_name["near"]
    # car 12 km * 0.17 + transit 3 km * 0.07
    assert near.carbon.group_co2_kg == round(12 * 0.17 + 3 * 0.07, 2)
    assert near.carbon.car_baseline_kg == round(15 * 0.17, 2)
    assert {row.user_id: row.co2_kg for row in near.per_user} == {"user-1": 2.04, "user-2": 0.21}


def test_fairness_and_carbon_priorities_change_the_ranking(db):
    seed()
    plain = recommend(RecommendationRequest(scenario_id="m1", k=3, criterion_weights={"rating": 0, "cost": 0, "proximity": 100}))
    fair = recommend(RecommendationRequest(scenario_id="m1", k=3, criterion_weights={"rating": 0, "cost": 0, "proximity": 100},
                                           mobility=MobilityPreferences(fairness=80)))
    green = recommend(RecommendationRequest(scenario_id="m1", k=3, criterion_weights={"rating": 0, "cost": 0, "proximity": 100},
                                            mobility=MobilityPreferences(carbon=80)))
    assert fair.recommendations[0].candidate.name == "fair"
    assert green.recommendations[0].candidate.name == "green"
    assert fair.recommendations[0].score_breakdown.mobility_fairness_component > 0
    assert plain.recommendations[0].score_breakdown.mobility_fairness_component == 0


def test_mobility_priorities_are_bounded():
    with pytest.raises(ValueError):
        MobilityPreferences(fairness=50, carbon=40)


def test_accessibility_keeps_only_verified_step_free_venues(db):
    seed(accessible=True, access=(False, True, None))
    result = recommend(RecommendationRequest(scenario_id="m1", k=3))
    assert [item.candidate.name for item in result.recommendations] == ["fair"]
    assert result.recommendations[0].accessible_verified
    # The same requirement can come from the stated conditions instead of the scenario flag.
    seed("m2", access=(False, True, None))
    conditioned = recommend(RecommendationRequest(scenario_id="m2", k=3, conditions=UserConditions(required_features=["accessible"])))
    assert [item.candidate.name for item in conditioned.recommendations] == ["fair"]
    assert any("tekerlekli sandalye" in warning for warning in conditioned.warnings)
    # Unverifiable requirements still produce no false matches.
    quiet = recommend(RecommendationRequest(scenario_id="m2", k=3, conditions=UserConditions(required_features=["quiet"])))
    assert quiet.recommendations == []


def test_google_accessibility_parsing():
    info = accessibility_from_google({"accessibilityOptions": {"wheelchairAccessibleEntrance": True, "wheelchairAccessibleRestroom": "x"}})
    assert info.wheelchair_entrance is True and info.wheelchair_restroom is None
    assert accessibility_from_google({}) is None


def end_the_day():
    """Counts are published the day after: everything recorded so far becomes a day older."""
    with get_conn() as conn:
        conn.execute("CREATE TEMP TABLE older AS SELECT * FROM city_demand")
        conn.execute("DELETE FROM city_demand")
        conn.execute("INSERT INTO city_demand SELECT cell, date(day, '-1 day'), meetings, people, sum_tmax, transit_people FROM older")
        conn.execute("DROP TABLE older")


def test_city_panel_counts_real_meetings_once_and_hides_small_cells(db):
    for index in range(9):
        seed(f"c{index}")
        response = recommend(RecommendationRequest(scenario_id=f"c{index}", k=3))
        city_panel.record_meeting(response.scenario, response.recommendations[0])
        city_panel.record_meeting(response.scenario, response.recommendations[0])  # re-rank: same meeting
        if index in (2, 5):
            end_the_day()
    seed("c9")
    response = recommend(RecommendationRequest(scenario_id="c9", k=3))
    city_panel.record_meeting(response.scenario, response.recommendations[0], lambda: False)  # a saved room counted lately
    end_the_day()
    assert city_panel.demand()["cells"] == []  # 9 meetings on three days: below the threshold
    city_panel.record_meeting(response.scenario, response.recommendations[0])
    assert city_panel.demand()["cells"] == []  # today is not published yet
    end_the_day()
    cells = city_panel.demand()["cells"]
    assert len(cells) == 1 and cells[0]["meetings"] == 10 and cells[0]["avg_people"] == 2
    assert 0 <= cells[0]["transit_share"] <= 1
    # Sample data never counts, and nothing about people is stored.
    seed("sample", input_mode="synthetic")
    sample = recommend(RecommendationRequest(scenario_id="sample", k=3))
    city_panel.record_meeting(sample.scenario, sample.recommendations[0])
    with get_conn() as conn:
        columns = [row[1] for row in conn.execute("PRAGMA table_info(city_demand)")]
        total = conn.execute("SELECT SUM(meetings) FROM city_demand").fetchone()[0]
    assert total == 10
    assert columns == ["cell", "day", "meetings", "people", "sum_tmax", "transit_people"]


def test_parallel_requests_and_one_address_add_little_to_the_panel(db):
    from concurrent.futures import ThreadPoolExecutor

    from app.services.request_context import current_session, current_visitor

    def count():
        with get_conn() as conn:
            return conn.execute("SELECT COALESCE(SUM(meetings), 0) FROM city_demand").fetchone()[0]

    seed("same")
    response = recommend(RecommendationRequest(scenario_id="same", k=1))
    with ThreadPoolExecutor(12) as pool:  # one answer asked for many times at once
        list(pool.map(lambda _: city_panel.record_meeting(response.scenario, response.recommendations[0]), range(48)))
    assert count() == 1
    visitor = current_visitor.set("address-a")
    try:
        for index in range(6):  # fresh sessions from one address
            session = current_session.set(f"fresh-{index}")
            seed(f"v{index}")
            answer = recommend(RecommendationRequest(scenario_id=f"v{index}", k=1))
            city_panel.record_meeting(answer.scenario, answer.recommendations[0])
            current_session.reset(session)
    finally:
        current_visitor.reset(visitor)
    assert count() == 1 + city_panel.PER_ADDRESS


def fill_cell(cell, day, meetings=10):
    """``meetings`` on that day, and enough earlier single-day traces to pass the three-day rule."""
    from datetime import date, timedelta

    with get_conn() as conn:
        for back, count in ((0, meetings - 2), (1, 1), (2, 1)):
            conn.execute("INSERT INTO city_demand VALUES (?, ?, ?, ?, ?, ?)",
                         (cell, (date.fromisoformat(day) - timedelta(days=back)).isoformat(), count, count * 3, count * 30, count))


def test_city_panel_resists_singling_out_one_meeting(db):
    from datetime import date, timedelta

    from app.services.request_context import current_session

    # One session searching again and again near the same place counts once.
    token = current_session.set("session-a")
    try:
        for index in range(12):
            seed(f"r{index}")
            response = recommend(RecommendationRequest(scenario_id=f"r{index}", k=1))
            city_panel.record_meeting(response.scenario, response.recommendations[0])
    finally:
        current_session.reset(token)
    with get_conn() as conn:
        assert conn.execute("SELECT SUM(meetings) FROM city_demand").fetchone()[0] == 1
        conn.execute("DELETE FROM city_demand")
    # Arbitrary periods would let two answers be subtracted; counts move in steps of five.
    cell, today = city_panel.cell_of(38.42, 27.14), date.today()
    fill_cell(cell, (today - timedelta(days=3)).isoformat(), 13)
    assert {city_panel.demand(days)["days"] for days in (1, 29, 30)} == {30}
    assert city_panel.demand(31)["days"] == 90 and city_panel.demand(5000)["days"] == 365
    assert city_panel.demand(30)["cells"][0]["meetings"] == 10


def test_square_cells_become_h3_cells(db):
    from datetime import date, timedelta

    import h3

    day = (date.today() - timedelta(days=2)).isoformat()
    fill_cell("38.42,27.14", day, 6)
    fill_cell(city_panel.cell_of(38.42, 27.14), day, 4)
    city_panel.upgrade_cells()
    city_panel.upgrade_cells()
    [cell] = city_panel.demand()["cells"]
    assert cell["meetings"] == 10 and h3.get_resolution(cell["cell"]) == 8 and len(cell["boundary"]) == 6


def test_transit_access_layer_counts_each_trip_once_per_cell(db, monkeypatch, tmp_path):
    import shutil
    from datetime import date, timedelta
    from pathlib import Path

    from fastapi.testclient import TestClient

    from app.main import create_app
    from app.services import transit_service

    feeds = tmp_path / "gtfs" / "izmir"
    feeds.mkdir(parents=True)
    shutil.make_archive(str(feeds / "bus-eshot-gtfs"), "zip", Path(__file__).parent / "fixtures" / "gtfs_mini")
    monkeypatch.setenv("TRANSIT_DATA_DIR", str(tmp_path / "gtfs"))
    get_settings.cache_clear()
    transit_service._networks.clear()
    city_panel._access.clear()
    monkeypatch.setattr(city_panel, "_typical_weekday", lambda: date(2026, 12, 21))
    cell = city_panel.cell_of(38.40, 27.10)  # stop A of the test feed
    fill_cell(cell, (date.today() - timedelta(days=2)).isoformat())
    with TestClient(create_app()) as client:
        layer = client.get("/city/access", params={"city": "izmir"}).json()
        served = {item["cell"]: item for item in layer["cells"]}
        assert layer["name"] == "İzmir" and served[cell]["trips_per_day"] > 0 and served[cell]["access"] == "weak"
        found = client.get("/city/demand").json()["cells"][0]
        assert found["trips_per_day"] == served[cell]["trips_per_day"] and found["access"] == "weak"
        assert client.get("/city/access", params={"city": "ankara"}).status_code == 404


def test_a_person_who_counts_double_pulls_fairness_towards_them(db):
    """Two venues with mirrored trips: 50/20 and 20/50 minutes."""
    from app.schemas import MobilityPreferences

    seed("mirror")
    for candidate, minutes in (("near", (50, 20)), ("fair", (20, 50)), ("green", (60, 60))):
        for index, minute in enumerate(minutes, 1):
            session_store.save_route(RouteMetric(id=f"{candidate}-{index}", scenario_id="mirror", user_id=f"user-{index}",
                                                 candidate_id=candidate, duration_seconds=minute * 60, distance_meters=5000, provider="synthetic"))
    ask = lambda weights: recommend(RecommendationRequest(scenario_id="mirror", k=3, mobility=MobilityPreferences(fairness=80),
                                                          participant_proximity_weights=weights)).recommendations[0].candidate.id
    assert ask({"user-1": 2, "user-2": 1}) == "fair"  # the first person travels 20 minutes
    assert ask({"user-1": 1, "user-2": 2}) == "near"
