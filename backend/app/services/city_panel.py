"""Anonymous city panel for municipalities: where groups meet and how well transit serves it.

Demand: when a real group (people's own places, not sample data) gets its recommendations, only the
first venue's H3 cell (resolution 8, ~0.7 km2), the group size, the longest trip and how many people
came by public transit are added to a daily total. No participant location, name, session or scenario
id is stored. Cells are published only when they hold at least MIN_MEETINGS meetings on MIN_DAYS
different days of the period; counts and averages are rounded and only fixed periods can be asked for.
One session counts once per cell and day, one address PER_ADDRESS times, a saved room once in 30 days,
and the current day is published only after it has ended. This keeps ordinary groups anonymous; it does
not stop somebody who invents meetings from many addresses, hence the coarse averages.

Access: how many public-transport trips serve each cell on an ordinary weekday, from the cities' open
timetables. It contains no user data.
"""
from __future__ import annotations

import threading
import time
from datetime import date, datetime, timedelta, timezone

import h3

from ..db import get_conn
from ..schemas import Recommendation, Scenario
from . import transit_service
from .request_context import current_session, current_visitor

RESOLUTION = 8
MIN_MEETINGS = 10
MIN_DAYS = 3  # ...on at least this many different days
PER_ADDRESS = 2  # meetings per cell and day from one internet address
ROUND_TO = 5
PERIODS = (30, 90, 365)
# Trips per weekday through a cell: under about two an hour is weak, over about eight an hour is good.
WEAK_TRIPS, GOOD_TRIPS = 36, 144
_recorded: dict[object, float] = {}  # what was counted lately -> time; kept in memory only
_access: dict[str, tuple[object, date, dict[str, int]]] = {}
_access_lock = threading.Lock()
_record_lock = threading.Lock()


def cell_of(lat: float, lng: float) -> str:
    return h3.latlng_to_cell(lat, lng, RESOLUTION)


def _boundary(cell: str) -> list[list[float]]:
    return [[round(lat, 5), round(lng, 5)] for lat, lng in h3.cell_to_boundary(cell)]


NOTICE = "2026-12-22"  # date of the data-processing notice that describes these cells
KEEP_DAYS = 400


def purge() -> None:
    limit = (datetime.now(timezone.utc).date() - timedelta(days=KEEP_DAYS)).isoformat()
    with get_conn() as conn:
        conn.execute("DELETE FROM city_demand WHERE day < ?", (limit,))


def record_meeting(scenario: Scenario, top: Recommendation, counts=lambda: True) -> None:
    """``counts`` is asked last and may refuse, e.g. for a saved room that was counted lately."""
    if scenario.input_mode != "link":
        return
    now = time.monotonic()
    cell, day = cell_of(top.candidate.lat, top.candidate.lng), datetime.now(timezone.utc).date().isoformat()
    session, visitor = current_session.get(), current_visitor.get()
    marks = [scenario.id] + ([(hash(session), cell, day)] if session else [])
    transit = sum(1 for row in top.per_user if row.travel_mode == "transit")
    longest = max(row.raw_duration_minutes for row in top.per_user)
    with _record_lock:  # identical requests can arrive at the same moment
        for key in [k for k, at in _recorded.items() if now - at > 86400]:
            del _recorded[key]
        if any(mark in _recorded for mark in marks):  # re-ranked, or the same people searching again
            _recorded[scenario.id] = now
            return
        if visitor:  # one address adds little to a cell, whatever sessions it opens
            mine = [(visitor, cell, day, number) for number in range(PER_ADDRESS)]
            free = next((mark for mark in mine if mark not in _recorded), None)
            if free is None:
                return
            marks.append(free)
        if not counts():
            return
        with get_conn() as conn:
            conn.execute(
                """INSERT INTO city_demand (cell, day, meetings, people, sum_tmax, transit_people)
                   VALUES (?, ?, 1, ?, ?, ?)
                   ON CONFLICT(cell, day) DO UPDATE SET meetings = meetings + 1, people = people + excluded.people,
                   sum_tmax = sum_tmax + excluded.sum_tmax, transit_people = transit_people + excluded.transit_people""",
                (cell, day, len(top.per_user), longest, transit),
            )
        _recorded.update(dict.fromkeys(marks, now))


def upgrade_cells() -> None:
    """Convert totals stored under square "lat,lng" cells to H3 cells."""
    with get_conn() as conn:
        for row in conn.execute("SELECT * FROM city_demand WHERE cell LIKE '%,%'").fetchall():
            lat, lng = (float(part) for part in row["cell"].split(","))
            conn.execute(
                """INSERT INTO city_demand (cell, day, meetings, people, sum_tmax, transit_people) VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(cell, day) DO UPDATE SET meetings = meetings + excluded.meetings, people = people + excluded.people,
                   sum_tmax = sum_tmax + excluded.sum_tmax, transit_people = transit_people + excluded.transit_people""",
                (cell_of(lat, lng), row["day"], row["meetings"], row["people"], row["sum_tmax"], row["transit_people"]))
            conn.execute("DELETE FROM city_demand WHERE cell = ? AND day = ?", (row["cell"], row["day"]))


def _typical_weekday() -> date:
    """The Tuesday after next: a regular working day that the published timetables cover."""
    today = datetime.now(timezone.utc).date()
    return today + timedelta(days=(1 - today.weekday()) % 7 + 7)


def city_service(city: str) -> tuple[date, dict[str, int]] | None:
    """Trips per cell on an ordinary weekday; computed once per timetable version."""
    files = transit_service.city_files(city)
    if not files:
        return None
    version = tuple((path.name, path.stat().st_mtime_ns) for path in files)
    with _access_lock:
        known = _access.get(city)
        if known and known[0] == version:
            return known[1], known[2]
        day = _typical_weekday()
        net = transit_service.network_for(city, day)
        if net is None:
            return None
        stop_cells = [cell_of(lat, lng) for lat, lng in zip(net.stop_lat, net.stop_lng)]
        trips: dict[str, int] = {}
        for route in range(net.n_routes):
            stops = net.route_stops[net.route_stop_off[route]:net.route_stop_off[route + 1]]
            for cell in {stop_cells[stop] for stop in stops}:  # a trip counts once per cell
                trips[cell] = trips.get(cell, 0) + net.route_trip_count[route]
        _access[city] = (version, day, trips)
        return day, trips


def access_level(trips: int) -> str:
    return "weak" if trips < WEAK_TRIPS else "good" if trips >= GOOD_TRIPS else "medium"


def access(city: str) -> dict | None:
    spec = transit_service.CITIES.get(city)
    service = city_service(city) if spec else None
    if service is None:
        return None
    day, trips = service
    return {
        "city": city, "name": spec["name"], "attribution": spec["attribution"], "date": day.isoformat(),
        "weak_under": WEAK_TRIPS, "good_from": GOOD_TRIPS,
        "cells": [{"cell": cell, "boundary": _boundary(cell), "trips_per_day": count, "access": access_level(count)}
                  for cell, count in sorted(trips.items())],
    }


def demand(days: int = 30) -> dict:
    days = next((period for period in PERIODS if days <= period), PERIODS[-1])
    today = datetime.now(timezone.utc).date()
    since = (today - timedelta(days=days)).isoformat()
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT cell, SUM(meetings) AS meetings, SUM(people) AS people, SUM(sum_tmax) AS sum_tmax,
                      SUM(transit_people) AS transit FROM city_demand WHERE day >= ? AND day < ? GROUP BY cell
               HAVING SUM(meetings) >= ? AND COUNT(*) >= ? ORDER BY meetings DESC, cell LIMIT 500""",
            (since, today.isoformat(), MIN_MEETINGS, MIN_DAYS),
        ).fetchall()
    cells = []
    for row in rows:
        lat, lng = h3.cell_to_latlng(row["cell"])
        city = transit_service.city_for([(lat, lng)])
        service = city_service(city) if city else None
        trips = service[1].get(row["cell"], 0) if service else None
        cells.append({
            "cell": row["cell"], "boundary": _boundary(row["cell"]), "lat": round(lat, 4), "lng": round(lng, 4),
            "meetings": row["meetings"] // ROUND_TO * ROUND_TO,
            "avg_people": round(row["people"] / row["meetings"]),
            "avg_longest_trip_minutes": round(row["sum_tmax"] / row["meetings"] / 10) * 10,
            "transit_share": round(row["transit"] / row["people"], 1) if row["people"] else 0.0,
            "trips_per_day": trips, "access": access_level(trips) if trips is not None else None,
        })
    return {"days": days, "min_meetings": MIN_MEETINGS, "min_days": MIN_DAYS, "cell_km": 1, "rounded_to": ROUND_TO, "cells": cells}
