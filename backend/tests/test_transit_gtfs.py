"""Tests for the local GTFS/RAPTOR transit engine (app.services.transit_gtfs)."""

from __future__ import annotations

import csv
import heapq
import math
import os
import random
import resource
import sys
import time
import tracemalloc
import zipfile
from bisect import bisect_left
from datetime import date
from pathlib import Path

import pytest

from app.services.transit_gtfs import (
    GeoPoint,
    TransitNetwork,
    _haversine_m,
    _M_PER_DEG_LAT,
    _walk_s,
    covers,
    load_network,
    network_bbox,
    travel_times,
    travel_times_by_departure,
    trips_arriving_by,
)

FIXTURE = Path(__file__).parent / "fixtures" / "gtfs_mini"
REAL_DIR = Path(os.environ.get("ORTAYOL_GTFS_DIR", Path(__file__).resolve().parents[2] / "output" / "gtfs" / "izmir"))
REAL_FEEDS = ["bus-eshot-gtfs.zip", "rail-metro-gtfs.zip", "rail-tramizmir-gtfs.zip", "rail-izban-gtfs.zip"]

MONDAY = date(2026, 12, 21)
HOLIDAY = date(2026, 12, 23)  # Wednesday: WK removed, HOL added in calendar_dates.txt
SATURDAY = date(2026, 12, 26)
SUNDAY = date(2026, 12, 27)

A = GeoPoint(38.40, 27.10)
B = GeoPoint(38.45, 27.10)
C = GeoPoint(38.50, 27.10)
F = GeoPoint(38.5005, 27.22)
G = GeoPoint(38.40, 27.16)
Z = GeoPoint(38.30, 27.30)  # in stops.txt but never served
FAR_AWAY = GeoPoint(38.85, 27.10)  # ~50 km north, no stops


def hms(text: str) -> int:
    h, m, s = (int(x) for x in text.split(":"))
    return h * 3600 + m * 60 + s


def walk(p: GeoPoint, q: GeoPoint, speed: float = 1.25) -> int:
    return _walk_s(_haversine_m(p.lat, p.lng, q.lat, q.lng), speed)


@pytest.fixture(scope="module")
def monday() -> TransitNetwork:
    return load_network([FIXTURE], MONDAY)


def write_feed(root: Path, tables: dict[str, list[list[object]]]) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    for name, rows in tables.items():
        with open(root / name, "w", newline="", encoding="utf-8") as fh:
            csv.writer(fh).writerows(rows)
    return root


def zip_feed(src: Path, dest: Path, prefix: str = "") -> Path:
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
        if prefix:
            zf.writestr(prefix, "")  # explicit directory entry, as in the ESHOT zip
        for file in sorted(src.glob("*.txt")):
            zf.write(file, prefix + file.name)
    return dest


# --------------------------------------------------------------------------- #
# Exact travel times on the fixture
# --------------------------------------------------------------------------- #


def test_direct_ride_and_waiting_for_next_departure(monday):
    # 07:50 at A -> 08:00 bus -> C 08:20
    assert travel_times(monday, A, [C], hms("07:50:00")) == [1800]
    # 08:01 just missed it -> wait for 08:30 -> C 08:50
    assert travel_times(monday, A, [C], hms("08:01:00")) == [2940]
    # standing at A exactly at departure time still catches the bus
    assert travel_times(monday, A, [B], hms("08:00:00")) == [600]


def test_latest_trip_that_arrives_in_time(monday):
    # Buses leave A at 08:00 and 08:30 and reach C 20 minutes later; walking there takes 2.5 hours.
    by = lambda *times, **kw: [row[0] for row in trips_arriving_by(
        monday, A, [C], [hms(t) for t in times], step_s=60, max_direct_walk_s=2400, **kw)]
    assert by("08:50:00", "08:49:00") == [(1200, hms("08:30:00"), 1), (1200, hms("08:00:00"), 1)]
    # The last bus before 14:00 arrives at 08:50: nobody is told to wait for hours at the venue ...
    assert by("13:00:00") == [None]
    # ... unless the caller accepts the wait, or accepts walking all the way.
    assert by("13:00:00", max_early_s=5 * 3600) == [(1200, hms("08:30:00"), 1)]
    assert trips_arriving_by(monday, A, [C], [hms("13:00:00")])[0][0][::2] == (walk(A, C), 0)
    assert trips_arriving_by(monday, A, [], [hms("08:50:00")]) == [[]]


def test_step_free_network_leaves_out_what_the_feed_marks_as_not_accessible(tmp_path):
    tables = {}
    for file in FIXTURE.glob("*.txt"):
        with open(file, newline="", encoding="utf-8") as fh:
            tables[file.name] = list(csv.reader(fh))
    stops, trips = tables["stops.txt"], tables["trips.txt"]
    stop_col, trip_col = stops[0].index("stop_id"), trips[0].index("trip_id")
    by_place = {(row[stops[0].index("stop_lat")], row[stops[0].index("stop_lon")]): row[stop_col] for row in stops[1:]}
    blocked = next(name for (lat, lng), name in by_place.items() if float(lat) == B.lat and float(lng) == B.lng)
    tables["stops.txt"] = [row + [mark] for row, mark in zip(stops, ["wheelchair_boarding"] + ["2" if row[stop_col] == blocked else "1" for row in stops[1:]])]
    tables["trips.txt"] = [row + [mark] for row, mark in zip(trips, ["wheelchair_accessible"] + ["1"] * (len(trips) - 1))]
    feed = write_feed(tmp_path / "wheel", tables)
    usual, step_free = load_network([feed], MONDAY), load_network([feed], MONDAY, accessible=True)
    assert usual.wheelchair["blocked"] == 1 and usual.wheelchair["trips_ok"] > 0
    assert travel_times(usual, A, [B], hms("08:00:00")) == [600]
    assert travel_times(step_free, A, [B], hms("08:00:00")) == [walk(A, B)]  # nobody gets off at B
    assert travel_times(step_free, A, [C], hms("07:50:00")) == [1800]  # the bus still passes through


def test_transfer_via_footpath(monday):
    # A 08:00 -> C 08:20, walk 55.6 m to D (45 s), 08:25 bus -> F 08:45
    assert walk(C, GeoPoint(38.5005, 27.10)) == 45
    assert travel_times(monday, A, [F], hms("07:50:00")) == [3300]
    # Without a transfer, or without a footpath to D, F is unreachable (walking ~15 km > horizon).
    assert travel_times(monday, A, [F], hms("07:50:00"), max_transfers=0) == [None]
    assert travel_times(monday, A, [F], hms("07:50:00"), transfer_radius_m=30) == [None]


def test_later_departure_gives_different_time(monday):
    morning = travel_times(monday, A, [F], hms("07:50:00"))
    missed = travel_times(monday, A, [F], hms("08:01:00"))  # 08:30 -> C 08:50 -> 08:55 -> F 09:15
    afternoon = travel_times(monday, A, [F], hms("14:00:00"))  # 14:00 -> C 14:20 -> 14:30 -> F 14:50
    assert (morning, missed, afternoon) == ([3300], [4440], [3000])


def test_missing_intermediate_time_is_interpolated(monday):
    # r1_wk_1500 has an empty time at B, halfway between A 15:00 and C 15:20.
    assert travel_times(monday, A, [B], hms("14:50:00")) == [1200]


def test_walking_chosen_when_faster(monday):
    near = GeoPoint(38.402, 27.10)  # 222 m north of A
    assert travel_times(monday, A, [near], hms("08:00:00")) == [walk(A, near)] == [178]
    # Transit wins in the morning, but at 15:21 the next bus is 23:50 -> walking (4448 s).
    assert travel_times(monday, A, [B], hms("07:55:00")) == [900]
    assert travel_times(monday, A, [B], hms("15:21:00")) == [walk(A, B)] == [4448]


def test_unreachable_is_none_and_order_is_kept(monday):
    result = travel_times(monday, A, [FAR_AWAY, C, FAR_AWAY], hms("07:50:00"))
    assert result == [None, 1800, None]
    assert travel_times(monday, A, [F], hms("21:00:00")) == [None]  # no R2 service in the evening
    assert travel_times(monday, A, [], hms("07:50:00")) == []
    # A tight horizon cuts off the 30-minute ride.
    assert travel_times(monday, A, [C], hms("07:50:00"), horizon_s=1500) == [None]


def test_times_after_midnight(monday):
    # 23:40 at A -> 23:50 night bus -> C at 24:15:00 (= 87300 s)
    assert travel_times(monday, A, [C], hms("23:40:00")) == [2100]
    # The previous day's night bus runs on Saturday morning at 00:05 from B (Friday is WK).
    saturday = load_network([FIXTURE], SATURDAY)
    assert travel_times(saturday, B, [C], 0) == [900]
    # Saturday (WE) has no night bus, so on Sunday at 00:00 only walking is left.
    sunday = load_network([FIXTURE], SUNDAY)
    assert travel_times(sunday, B, [C], 0) == [walk(B, C)]


def test_service_date_filtering():
    monday = load_network([FIXTURE], MONDAY)
    tuesday = load_network([FIXTURE], date(2026, 12, 22))
    saturday = load_network([FIXTURE], SATURDAY)
    holiday = load_network([FIXTURE], HOLIDAY)

    assert monday.n_trips == 8  # 5 R1 + 3 R2 weekday trips
    assert tuesday.n_trips == 9  # + Monday's night bus after midnight (B, C)
    assert saturday.n_trips == 4  # 2 R1 + 1 R3 weekend trips + Friday's night bus

    # Weekend timetable: 07:50 -> 09:00 bus -> C 09:24; R2 does not run.
    assert travel_times(saturday, A, [C, F], hms("07:50:00")) == [5640, None]
    # R3 (A -> G) runs on weekends and on the holiday, not on a normal Monday.
    assert travel_times(saturday, A, [G], hms("09:50:00")) == [1800]
    assert travel_times(holiday, A, [G], hms("09:50:00")) == [1500]
    assert travel_times(monday, A, [G], hms("09:50:00")) == [walk(A, G)]
    # The holiday removes the weekday service: no transit A -> F.
    assert travel_times(holiday, A, [F], hms("07:50:00")) == [None]


def test_calendar_fallback_outside_feed_range():
    # The fixture calendar ends 2027-02-28; a Monday in June falls back to Monday 2027-02-22.
    june = load_network([FIXTURE], date(2027, 6, 7))
    assert june.service_dates == {"gtfs_mini": date(2027, 2, 22)}
    assert june.fallback_feeds == ["gtfs_mini"]
    assert travel_times(june, A, [C, F], hms("07:50:00")) == [1800, 3300]
    inside = load_network([FIXTURE], MONDAY)
    assert inside.service_dates == {"gtfs_mini": MONDAY} and inside.fallback_feeds == []


def test_zip_and_directory_inputs_agree(tmp_path, monday):
    root_zip = zip_feed(FIXTURE, tmp_path / "root.zip")
    nested_zip = zip_feed(FIXTURE, tmp_path / "nested.zip", prefix="GtfsFiles/")
    nested_dir = tmp_path / "unzipped"
    with zipfile.ZipFile(nested_zip) as zf:
        zf.extractall(nested_dir)  # directory with the tables inside GtfsFiles/

    dests = [C, F, B, G, FAR_AWAY]
    departs = [hms("07:50:00"), hms("08:01:00"), hms("14:00:00"), hms("23:40:00")]
    expected = travel_times_by_departure(monday, A, dests, departs)
    for source in (root_zip, nested_zip, str(nested_zip), nested_dir):
        net = load_network([source], MONDAY)
        assert net.stats() == monday.stats()
        assert travel_times_by_departure(net, A, dests, departs) == expected


def test_missing_or_broken_feed_raises(tmp_path):
    broken = tmp_path / "broken.zip"
    broken.write_text("<html>not a zip</html>")
    with pytest.raises(ValueError):
        load_network([broken], MONDAY)
    with pytest.raises(FileNotFoundError):
        load_network([tmp_path / "missing.zip"], MONDAY)
    with pytest.raises(ValueError):
        load_network([write_feed(tmp_path / "partial", {"stops.txt": [["stop_id"]]})], MONDAY)


def test_multiple_feeds_are_namespaced_and_connected_by_walking(tmp_path):
    # Second feed reuses the ids "A", "B", "WK" and "r1_wk_0800"; its calendar
    # expired in 2025, so it falls back to its last Monday (2025-06-30).
    feed2 = write_feed(tmp_path / "metro", {
        "stops.txt": [["stop_id", "stop_name", "stop_lat", "stop_lon"],
                      ["A", "Near F", 38.5005, 27.2205], ["B", "East", 38.5005, 27.28]],
        "routes.txt": [["route_id", "route_type"], ["X", 1]],
        "calendar.txt": [["service_id", "monday", "tuesday", "wednesday", "thursday", "friday",
                          "saturday", "sunday", "start_date", "end_date"],
                         ["WK", 1, 1, 1, 1, 1, 0, 0, 20250101, 20250630]],
        "trips.txt": [["route_id", "service_id", "trip_id"], ["X", "WK", "r1_wk_0800"]],
        "stop_times.txt": [["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
                           ["r1_wk_0800", "09:00:00", "09:00:00", "A", 1],
                           ["r1_wk_0800", "09:10:00", "09:10:00", "B", 2]],
    })
    net = load_network([FIXTURE, feed2], MONDAY)
    assert net.service_dates == {"gtfs_mini": MONDAY, "metro": date(2025, 6, 30)}
    assert net.fallback_feeds == ["metro"]
    assert {"gtfs_mini:A", "gtfs_mini:B", "metro:A", "metro:B"} <= set(net.stop_ids)
    assert net.n_trips == 9

    east = GeoPoint(38.5005, 27.28)
    # A 08:00 -> C 08:20 ~> D -> F 08:45 ~> metro:A (35 s) -> 09:00 -> 09:10
    assert walk(F, GeoPoint(38.5005, 27.2205)) == 35
    assert travel_times(net, A, [east], hms("07:50:00")) == [4800]
    assert travel_times(net, A, [east], hms("07:50:00"), max_transfers=1) == [None]


def test_frequencies_are_expanded(tmp_path):
    feed = write_feed(tmp_path / "freq", {
        "stops.txt": [["stop_id", "stop_lat", "stop_lon"], ["P", 38.40, 27.10], ["Q", 38.45, 27.10]],
        "calendar.txt": [["service_id", "monday", "tuesday", "wednesday", "thursday", "friday",
                          "saturday", "sunday", "start_date", "end_date"],
                         ["ALL", 1, 1, 1, 1, 1, 1, 1, 20260101, 20271231]],
        "trips.txt": [["route_id", "service_id", "trip_id"], ["M", "ALL", "m"]],
        "stop_times.txt": [["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
                           ["m", "06:00:00", "06:00:00", "P", 1], ["m", "06:08:00", "06:08:00", "Q", 2]],
        "frequencies.txt": [["trip_id", "start_time", "end_time", "headway_secs"],
                            ["m", "07:00:00", "08:00:00", 600], ["m", "23:30:00", "24:30:00", 1800]],
    })
    net = load_network([feed], MONDAY)
    assert net.n_trips == 6 + 2 + 1  # today 07:00..07:50, 23:30, 24:00; yesterday's 24:00 run
    assert travel_times(net, A, [B], hms("07:01:00")) == [9 * 60 + 8 * 60]  # 07:10 departure
    assert travel_times(net, A, [B], hms("07:55:00")) == [walk(A, B)]  # service over at 08:00
    assert travel_times(net, A, [B], hms("23:45:00")) == [15 * 60 + 8 * 60]  # 24:00 run
    assert travel_times(net, A, [B], hms("00:00:00")) == [8 * 60]  # yesterday's 24:00 run


def test_covers_and_bbox(monday):
    assert covers(monday, A)
    assert covers(monday, GeoPoint(38.4045, 27.10))  # ~500 m from A
    assert not covers(monday, GeoPoint(38.4065, 27.10))  # ~720 m
    assert covers(monday, GeoPoint(38.4065, 27.10), max_access_m=800)
    assert not covers(monday, Z)  # unserved stop is dropped
    assert not covers(monday, G)  # R3 does not run on Mondays
    assert network_bbox(monday) == (38.40, 27.10, 38.5005, 27.22)
    assert all(not stop_id.endswith(":Z") for stop_id in monday.stop_ids)


def test_network_without_service(tmp_path):
    net = load_network([FIXTURE], date(2026, 11, 1))  # before the calendar starts: fallback
    assert net.fallback_feeds == ["gtfs_mini"] and net.n_stops > 0
    quiet = write_feed(tmp_path / "quiet", {
        "stops.txt": [["stop_id", "stop_lat", "stop_lon"], ["P", 38.40, 27.10]],
        "trips.txt": [["route_id", "service_id", "trip_id"]],
        "stop_times.txt": [["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"]],
    })
    empty = load_network([quiet], MONDAY)
    assert empty.n_stops == 0 and not covers(empty, A)
    with pytest.raises(ValueError):
        network_bbox(empty)
    assert travel_times(empty, A, [GeoPoint(38.402, 27.10), FAR_AWAY], 0) == [178, None]


def test_by_departure_matches_single_queries(monday):
    dests = [C, F, B, G, FAR_AWAY]
    departs = [hms(t) for t in ("15:21:00", "07:50:00", "08:01:00", "14:00:00", "23:40:00", "07:50:00")]
    rows = travel_times_by_departure(monday, A, dests, departs)
    assert rows == [travel_times(monday, A, dests, t) for t in departs]


def test_results_are_deterministic(monday):
    fresh = load_network([FIXTURE], MONDAY)
    query = ([C, F, B], hms("07:50:00"))
    assert travel_times(monday, A, *query) == travel_times(fresh, A, *query) == travel_times(monday, A, *query)


# --------------------------------------------------------------------------- #
# Synthetic city-sized network: correctness against brute force + performance
# --------------------------------------------------------------------------- #


def write_synthetic_feed(root: Path, *, cols=50, rows=40, n_routes=200, route_len=25,
                         trips_per_route=40, seed=4209) -> int:
    """2,000 stops on a jittered 220 m grid, 200 random-walk routes, ~200k stop_times."""
    rng = random.Random(seed)
    lat0, lng0, step = 38.35, 27.00, 220.0
    dlat = step / _M_PER_DEG_LAT
    dlng = step / (_M_PER_DEG_LAT * math.cos(math.radians(lat0)))
    stops = [["stop_id", "stop_lat", "stop_lon"]]
    for r in range(rows):
        for c in range(cols):
            stops.append([f"s{r}_{c}", round(lat0 + (r + rng.uniform(-0.15, 0.15)) * dlat, 6),
                          round(lng0 + (c + rng.uniform(-0.15, 0.15)) * dlng, 6)])
    moves = [(0, 1), (1, 0), (0, -1), (-1, 0)]
    trips, stop_times = [["route_id", "service_id", "trip_id"]], [
        ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"]]

    def fmt(t: int) -> str:
        return f"{t // 3600:02d}:{t % 3600 // 60:02d}:{t % 60:02d}"

    n_rows = 0
    for route in range(n_routes):
        r, c = rng.randrange(rows), rng.randrange(cols)
        heading = rng.randrange(4)
        path, seen = [(r, c)], {(r, c)}
        while len(path) < route_len:
            options = [heading] if rng.random() < 0.75 else []
            options += rng.sample([(heading + 1) % 4, (heading + 3) % 4], 2) + [heading]
            for h in options:
                nr, nc = path[-1][0] + moves[h][0], path[-1][1] + moves[h][1]
                if 0 <= nr < rows and 0 <= nc < cols and (nr, nc) not in seen:
                    heading = h
                    path.append((nr, nc))
                    seen.add((nr, nc))
                    break
            else:
                break
        hops = [rng.randint(50, 110) for _ in path]
        first, headway = 5 * 3600 + rng.randrange(1200), rng.choice([600, 900, 1200])
        for k in range(trips_per_route):
            trip_id = f"t{route}_{k}"
            trips.append([f"r{route}", "ALL", trip_id])
            t = first + k * headway
            for seq, (sr, sc) in enumerate(path):
                stop_times.append([trip_id, fmt(t), fmt(t + 20), f"s{sr}_{sc}", seq + 1])
                t += 20 + hops[seq]
                n_rows += 1
    write_feed(root, {
        "stops.txt": stops,
        "routes.txt": [["route_id", "route_type"]] + [[f"r{i}", 3] for i in range(n_routes)],
        "calendar.txt": [["service_id", "monday", "tuesday", "wednesday", "thursday", "friday",
                          "saturday", "sunday", "start_date", "end_date"],
                         ["ALL", 1, 1, 1, 1, 1, 1, 1, 20260101, 20271231]],
        "trips.txt": trips,
        "stop_times.txt": stop_times,
    })
    return n_rows


def reference_times(net, origin, dests, t0, max_walk=600.0, speed=1.25, radius=250.0, horizon=3 * 3600):
    """Brute-force earliest arrival (Dijkstra over stops, unlimited transfers).

    Same walking model as the engine: access/egress walks, footpaths only
    right after a ride, direct walking if faster.
    """
    n, inf, limit = net.n_stops, 1 << 60, t0 + horizon
    label = [[inf] * n, [inf] * n]  # [reached on foot, reached by ride]
    fp_off, fp_nbr, fp_secs = net._footpaths(radius, speed)
    queue = []
    for s, d in net._stops_within(origin.lat, origin.lng, max_walk):
        a = t0 + _walk_s(d, speed)
        if a < label[0][s]:
            label[0][s] = a
            heapq.heappush(queue, (a, s, 0))
    while queue:
        a, s, by_ride = heapq.heappop(queue)
        if a > label[by_ride][s] or a > limit:
            continue
        if by_ride:
            for e in range(fp_off[s], fp_off[s + 1]):
                q, b = fp_nbr[e], a + fp_secs[e]
                if b < label[0][q]:
                    label[0][q] = b
                    heapq.heappush(queue, (b, q, 0))
        for e in range(net.stop_route_off[s], net.stop_route_off[s + 1]):
            r, p = net.stop_route_route[e], net.stop_route_pos[e]
            trips, base, soff = net.route_trip_count[r], net.route_time_off[r], net.route_stop_off[r]
            col = base + p * trips
            i = bisect_left(net.dep, a, col, col + trips)
            if i == col + trips:
                continue
            for pp in range(p + 1, net.route_stop_off[r + 1] - soff):
                q, b = net.route_stops[soff + pp], net.arr[base + pp * trips + (i - col)]
                if b < label[1][q]:
                    label[1][q] = b
                    heapq.heappush(queue, (b, q, 1))
    out = []
    for dest in dests:
        best = t0 + walk(origin, dest, speed)
        for s, d in net._stops_within(dest.lat, dest.lng, max_walk):
            best = min(best, min(label[0][s], label[1][s]) + _walk_s(d, speed))
        out.append(best - t0 if best - t0 <= horizon else None)
    return out


@pytest.fixture(scope="module")
def synthetic(tmp_path_factory):
    root = tmp_path_factory.mktemp("synthetic_gtfs")
    n_rows = write_synthetic_feed(root)
    tracemalloc.start()
    started = time.perf_counter()
    net = load_network([root], MONDAY)
    load_s = time.perf_counter() - started
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return net, n_rows, load_s, peak


def random_point(rng, net):
    s = rng.randrange(net.n_stops)
    return GeoPoint(net.stop_lat[s] + rng.uniform(-0.002, 0.002), net.stop_lng[s] + rng.uniform(-0.002, 0.002))


def test_synthetic_network_load_is_compact(synthetic):
    net, n_rows, load_s, peak = synthetic
    stats = net.stats()
    assert 1500 < stats["stops"] <= 2000 and stats["trips"] == 200 * 40  # unserved stops dropped
    assert stats["stop_times"] == n_rows >= 190_000
    assert stats["timetable_bytes"] / n_rows < 10  # ~8 bytes per stop_time
    assert peak < 64 * 2**20, f"peak traced memory while loading: {peak / 2**20:.1f} MiB"
    assert load_s < 20, f"load took {load_s:.1f}s (under tracemalloc)"


def test_synthetic_matches_brute_force(synthetic):
    net = synthetic[0]
    rng = random.Random(7)  # query 9 of this seed needs a transfer walk from a non-improving ride arrival
    for _ in range(30):
        origin = random_point(rng, net)
        dests = [random_point(rng, net) for _ in range(3)]
        t0 = rng.randrange(5 * 3600, 20 * 3600)
        radius, max_walk = rng.choice([150.0, 250.0, 400.0]), rng.choice([400.0, 600.0, 900.0])
        got = travel_times(net, origin, dests, t0, max_transfers=30, transfer_radius_m=radius, max_walk_m=max_walk)
        assert got == reference_times(net, origin, dests, t0, max_walk=max_walk, radius=radius)


def test_arrive_by_matches_a_scan_of_departures(synthetic):
    net = synthetic[0]
    rng = random.Random(5)
    for _ in range(6):
        origin, dests = random_point(rng, net), [random_point(rng, net) for _ in range(3)]
        targets = [hms("09:00:00") + 1800 * i for i in range(4)]
        got = trips_arriving_by(net, origin, dests, targets, step_s=600)
        for i, target in enumerate(targets):
            for j in range(3):
                expected = None
                for t0 in range(target, target - 4 * 3600, -600):
                    seconds = travel_times(net, origin, dests, t0)[j]
                    if seconds is not None and t0 + seconds <= target:
                        expected = (seconds, t0) if target - t0 - seconds <= 3600 else None
                        break
                assert (got[i][j][:2] if got[i][j] else None) == expected


def test_synthetic_query_performance(synthetic):
    net = synthetic[0]
    rng = random.Random(11)
    origin, dests = random_point(rng, net), [random_point(rng, net) for _ in range(3)]
    net._footpaths(250, 1.25)  # built once per network; measured separately below
    started = time.perf_counter()
    result = travel_times(net, origin, dests, hms("08:00:00"))
    elapsed = time.perf_counter() - started
    assert elapsed < 2.0, f"travel_times took {elapsed:.2f}s"
    assert any(r is not None for r in result)

    slots = [hms("14:00:00") + 1800 * i for i in range(11)]
    started = time.perf_counter()
    window = travel_times_by_departure(net, origin, dests, slots)
    assert time.perf_counter() - started < 2.0
    assert window == [travel_times(net, origin, dests, t) for t in slots]


# --------------------------------------------------------------------------- #
# Real İzmir feeds (only when downloaded)
# --------------------------------------------------------------------------- #


@pytest.mark.skipif(not all((REAL_DIR / f).exists() for f in REAL_FEEDS), reason="İzmir GTFS feeds not present")
def test_real_izmir_feeds():
    weekday = date(2026, 12, 22)
    started = time.perf_counter()
    net = load_network([REAL_DIR / f for f in REAL_FEEDS], weekday)
    load_s = time.perf_counter() - started
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    rss_mb = rss / 1e6 if sys.platform == "darwin" else rss / 1e3

    assert net.service_dates["bus-eshot-gtfs.zip"] == weekday
    assert "rail-izban-gtfs.zip" in net.fallback_feeds  # İZBAN calendar ended 2025-01-01
    assert net.service_dates["rail-izban-gtfs.zip"].weekday() == weekday.weekday()
    assert net.n_stop_times > 500_000
    assert load_s < 30, f"load took {load_s:.1f}s"
    assert rss_mb < 400, f"peak RSS {rss_mb:.0f} MB"

    konak = GeoPoint(38.4189, 27.1287)
    dests = [GeoPoint(38.4622, 27.2167), GeoPoint(38.4602, 27.1092), GeoPoint(38.4370, 27.1430)]
    assert covers(net, konak) and all(covers(net, d) for d in dests)
    travel_times(net, konak, dests, 14 * 3600)  # builds footpaths
    started = time.perf_counter()
    result = travel_times(net, konak, dests, 14 * 3600)
    assert time.perf_counter() - started < 2.0
    assert all(r is not None and 300 < r < 3600 for r in result), result


@pytest.mark.skipif(not all((REAL_DIR / f).exists() for f in REAL_FEEDS), reason="İzmir GTFS feeds not present")
def test_the_meeting_time_evaluation_measures_every_method(tmp_path):
    """The evaluation script runs the app's own code: a changed rule must not empty one of its methods."""
    import json
    import subprocess
    import sys

    out = tmp_path / "result.json"
    subprocess.run([sys.executable, "-m", "scripts.evaluate_meeting_time", "--groups", "2", "--jobs", "1", "--out", str(out)],
                   cwd=Path(__file__).resolve().parents[1], env={**os.environ, "TRANSIT_DATA_DIR": str(REAL_DIR.parent)}, check=True, capture_output=True)
    methods = json.loads(out.read_text(encoding="utf-8"))["methods"]
    assert set(methods) == {"midpoint", "place", "place_fair", "place_time", "ortayol"}
    assert all(method["reachable_share"] > 0 for method in methods.values())
