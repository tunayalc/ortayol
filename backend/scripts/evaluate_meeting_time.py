"""Does choosing the place, the time and fairness together help? A reproducible İzmir experiment.

For N synthetic groups the same meeting is planned in five ways, always with the app's own scoring
code (``app.services.scoring.recommend``) and the real ESHOT, metro and tram timetables:

* midpoint    the venue nearest to the geographic centre, at an arbitrary time in the window
* place       the place search alone: venue chosen by rating, price and straight-line proximity,
              at the same arbitrary time
* place+fair  the same time, with the fairness priority switched on
* place+time  the same venues, with the meeting time chosen as well
* ortayol     the whole app: also looks for venues in the area everybody reaches quickly

Everything about the groups is synthetic; nothing is read from users. Starting points are drawn
around real stops, more often around busy ones, within ``--spread`` km of each other. Venues are
points near stops around the search centre with random ratings and price levels, because venue data
may not be stored. The first four methods share one set of venues around the geographic centre; the
last one gets an equally large set, drawn the same way around its own centre. Trips have to arrive by the meeting time. A meeting that somebody cannot reach
counts as "unreachable" and is left out of the paired comparisons, which is reported.

    TRANSIT_DATA_DIR=<gtfs folder> python -m scripts.evaluate_meeting_time --groups 1000 --jobs 5 --out result.json
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import statistics
import tempfile
import time
from bisect import bisect
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from itertools import accumulate

CITY = "izmir"
METHODS = ("midpoint", "place", "place_fair", "place_time", "ortayol")
_net = None
_weights: list[float] = []


def _start() -> None:
    """Per process: an empty throwaway database, no Google, no downloads."""
    global _net, _weights
    os.environ.update(DATABASE_URL=f"sqlite:///{tempfile.mkdtemp()}/experiment.db", GOOGLE_MAPS_API_KEY="",
                      GOOGLE_MAPS_CALLS_ENABLED="false", TRANSIT_DOWNLOADS_ENABLED="false")
    from app.db import init_db
    from app.services import transit_service

    init_db()
    _net = transit_service.network_for(CITY, date.fromisoformat(DAY))
    boardings = [0] * _net.n_stops
    for route in range(_net.n_routes):
        for position in range(_net.route_stop_off[route], _net.route_stop_off[route + 1]):
            boardings[_net.route_stops[position]] += _net.route_trip_count[route]
    _weights = list(accumulate(boardings))


DAY = "2027-01-09"


def _km(a, b) -> float:
    from app.services.geo import haversine_m
    return haversine_m(*a, *b) / 1000


def _near_stop(rng: random.Random, stop: int) -> tuple[float, float]:
    angle, metres = rng.uniform(0, 2 * math.pi), 400 * math.sqrt(rng.random())
    lat = _net.stop_lat[stop] + metres * math.cos(angle) / 111_195
    return lat, _net.stop_lng[stop] + metres * math.sin(angle) / (111_195 * math.cos(math.radians(lat)))


def _people(rng: random.Random, size: int, spread_km: float) -> list[tuple[float, float]]:
    draw = lambda: bisect(_weights, rng.random() * _weights[-1])
    first = draw()
    anchor, people = (_net.stop_lat[first], _net.stop_lng[first]), [_near_stop(rng, first)]
    while len(people) < size:
        stop = draw()
        if _km(anchor, (_net.stop_lat[stop], _net.stop_lng[stop])) <= spread_km:
            people.append(_near_stop(rng, stop))
    return people


def _venues(rng: random.Random, centre: tuple[float, float], count: int):
    """Around the centre like the app's search; the circle grows when it is in the bay or in the hills."""
    for radius in (2500, 5000, 7500, 10000, 15000):
        stops = [stop for stop, _ in _net._stops_within(*centre, radius)]
        if len(stops) >= count:
            break
    return [(*_near_stop(rng, stop), round(rng.uniform(3.5, 4.9), 1), rng.randint(20, 3000), rng.randint(1, 3))
            for stop in rng.sample(stops, min(count, len(stops)))]


def run_group(task: tuple[int, dict]) -> dict | None:
    index, options = task
    from app.schemas import (MobilityPreferences, PlaceCandidate, RecommendationRequest, RouteMetric, Scenario,
                             SyntheticUser, TimeWindow)
    from app.services import session_store, transit_service
    from app.services.geo import centroid
    from app.services.search_centre import search_centre
    from app.services.scoring import EMISSION_FACTORS, jain_index, recommend

    rng = random.Random(f"{options['seed']}:{index}")
    users = [SyntheticUser(id=f"user-{i + 1}", label=f"Kişi {i + 1}", lat=lat, lng=lng, travel_mode="transit")
             for i, (lat, lng) in enumerate(_people(rng, rng.randint(2, 8), options["spread"]))]
    window = TimeWindow(date=DAY, start=options["start"], end=options["end"], step_minutes=options["step"])
    name = f"group-{index}"
    base = dict(id=name, city="İzmir", category="cafe", categories=["cafe"], group_size=len(users), travel_mode="transit",
                radius_m=2500, seed=index, users=users, session_only=True, input_mode="synthetic")
    centre = centroid(users)

    def venues_around(point):
        return [PlaceCandidate(id=f"v{i}", scenario_id=name, place_id=f"v{i}", name=f"Mekân {i}", address="", category="cafe",
                               rating=rating, review_count=reviews, lat=lat, lng=lng, provider="synthetic", price_level=price)
                for i, (lat, lng, rating, reviews, price) in enumerate(_venues(rng, point, options["venues"]))]

    places = venues_around(centre)
    if len(places) < 3:
        return {"index": index, "size": len(users), "skipped": "venues"}
    timed = Scenario(**base, time_window=window)
    session_store.put_scenario(timed)
    session_store.save_candidates(name, places)
    trips = transit_service.transit_trips(timed, places)
    slots = window.slots()
    slot = rng.randrange(len(slots))

    def minutes(venue: str, at: int) -> list[float] | None:  # of the current places and trips
        legs = [trips.get((user.id, venue), [None] * len(slots))[at] for user in users]
        return [leg.seconds / 60 for leg in legs] if all(legs) else None

    def result(venue: str, at: int) -> dict | None:
        values = minutes(venue, at)
        if values is None:
            return None
        place = next(item for item in places if item.id == venue)
        km = sum(_km((user.lat, user.lng), (place.lat, place.lng)) for user in users) * transit_service.ROUTE_FACTOR
        return {"max": max(values), "mean": statistics.mean(values), "jain": jain_index(values),
                "spread": max(values) - min(values), "co2": km * EMISSION_FACTORS["transit"], "rating": place.rating,
                "slot": slots[at]}

    out: dict = {"index": index, "size": len(users), "slot": slots[slot]}
    nearest = min(places, key=lambda item: _km(centre, (item.lat, item.lng)))
    out["midpoint"] = result(nearest.id, slot)

    # One fixed time: every venue everybody can reach by then, with its timetable trips.
    session_store.put_scenario(Scenario(**base))
    session_store.save_candidates(name, places)
    for place in places:
        values = minutes(place.id, slot)
        for user, value in zip(users, values or []):
            session_store.save_route(RouteMetric(id=f"{place.id}-{user.id}", scenario_id=name, user_id=user.id,
                                                 candidate_id=place.id, duration_seconds=value * 60,
                                                 distance_meters=_km((user.lat, user.lng), (place.lat, place.lng)) * 1000,
                                                 provider="fixed-time"))  # "gtfs" would mean: look it up for the window
    fair = MobilityPreferences(fairness=options["fairness"])
    for method, mobility in (("place", MobilityPreferences()), ("place_fair", fair)):
        try:
            top = recommend(RecommendationRequest(scenario_id=name, k=1, mobility=mobility)).recommendations
        except ValueError:  # nobody can meet anywhere at that time
            top = []
        out[method] = result(top[0].candidate.id, slot) if top else None

    def best_time_and_place() -> dict | None:
        session_store.put_scenario(timed)
        session_store.save_candidates(name, places)
        session_store.put_trips(name, transit_service.trips_key(timed), {place.id for place in places}, trips)
        for place in places:
            for user in users:
                session_store.save_route(RouteMetric(id=f"{place.id}-{user.id}", scenario_id=name, user_id=user.id,
                                                     candidate_id=place.id, duration_seconds=10 * 3600, provider="gtfs",
                                                     distance_meters=_km((user.lat, user.lng), (place.lat, place.lng)) * 1000))
        top = recommend(RecommendationRequest(scenario_id=name, k=1, mobility=fair)).recommendations if trips else []
        return result(top[0].candidate.id, slots.index(top[0].meeting_time[-5:])) if top and top[0].meeting_time else None

    out["place_time"] = best_time_and_place()
    *quicker, out["moved"] = search_centre(timed)
    if out["moved"]:
        places = venues_around(quicker)
        session_store.put_scenario(timed)
        trips = transit_service.transit_trips(timed, places)
        out["ortayol"] = best_time_and_place()
    else:
        out["ortayol"] = out["place_time"]
    session_store.delete_scenario(name)
    return out


def _interval(values: list[float], seed: int = 1) -> list[float]:
    """95% bootstrap interval of the mean."""
    rng = random.Random(seed)
    means = sorted(statistics.fmean(rng.choices(values, k=len(values))) for _ in range(1000))
    return [round(means[24], 2), round(means[974], 2)]


def summarise(rows: list[dict]) -> dict:
    from app.services.experiments import _wilcoxon_signed_rank

    rows = [row for row in rows if "skipped" not in row]
    report: dict = {"groups": len(rows), "mean_size": round(statistics.mean(row["size"] for row in rows), 2),
                    "centre_moved_share": round(statistics.mean(row["moved"] for row in rows), 3), "methods": {}, "ortayol_vs": {}}
    for method in METHODS:
        done = [row[method] for row in rows if row[method]]
        report["methods"][method] = {
            "reachable_share": round(len(done) / len(rows), 3),
            **{key: round(statistics.fmean(item[key] for item in done), 3) for key in ("max", "mean", "jain", "spread", "co2", "rating")},
            "median_max": round(statistics.median(item["max"] for item in done), 1),
        }
    for method in METHODS[:-1]:
        pairs = [(row["ortayol"], row[method]) for row in rows if row["ortayol"] and row[method]]
        change = [100 * (ours["max"] - other["max"]) / other["max"] for ours, other in pairs]
        minutes = [other["max"] - ours["max"] for ours, other in pairs]
        _, p_value = _wilcoxon_signed_rank(minutes)
        report["ortayol_vs"][method] = {
            "pairs": len(pairs),
            "longest_trip_change_of_means_pct": round(100 * (sum(o["max"] for o, _ in pairs) / sum(b["max"] for _, b in pairs) - 1), 1),
            "longest_trip_mean_change_pct": round(statistics.fmean(change), 1), "ci95_pct": _interval(change),
            "minutes_saved": round(statistics.fmean(minutes), 2), "ci95_minutes": _interval(minutes),
            "better_share": round(sum(value > 0.05 for value in minutes) / len(minutes), 3),
            "worse_share": round(sum(value < -0.05 for value in minutes) / len(minutes), 3),
            "jain_change": round(statistics.fmean(o["jain"] - b["jain"] for o, b in pairs), 3),
            "co2_change_pct": round(100 * (sum(o["co2"] for o, _ in pairs) / sum(b["co2"] for _, b in pairs) - 1), 1),
            "wilcoxon_p": p_value,
        }
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--groups", type=int, default=1000)
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--venues", type=int, default=12)
    parser.add_argument("--spread", type=float, default=15, help="km around the first person")
    parser.add_argument("--fairness", type=float, default=50)
    parser.add_argument("--start", default="13:00")
    parser.add_argument("--end", default="19:00")
    parser.add_argument("--step", type=int, default=30)
    parser.add_argument("--out")
    options = vars(parser.parse_args())
    started = time.time()
    with ProcessPoolExecutor(options["jobs"], initializer=_start) as pool:
        rows = list(pool.map(run_group, [(i, options) for i in range(options["groups"])], chunksize=5))
    report = {"city": CITY, "date": DAY, "options": {k: v for k, v in options.items() if k not in ("out", "jobs")},
              **summarise(rows)}
    print(json.dumps(report, ensure_ascii=False, indent=1))
    print(f"{time.time() - started:.0f} s")
    if options["out"]:
        with open(options["out"], "w", encoding="utf-8") as handle:
            json.dump({**report, "rows": rows}, handle, ensure_ascii=False)


if __name__ == "__main__":
    main()
