"""Public-transit travel times computed locally from GTFS timetables (RAPTOR).

Google route calls are capped at a few dozen per day, so for cities with a
published GTFS feed (İzmir, Konya, Gaziantep, Kocaeli) the planner
computes door-to-door transit times itself:

* :func:`load_network` reads one or more GTFS feeds (directories or ``.zip``
  files, tables at the root or inside one subfolder) and keeps only the trips
  that run on one service date.  Trips of the previous service day that run
  past midnight (``24:xx:xx`` times) are kept too, shifted to the new day.
  Every feed falls back to its latest matching weekday when the requested date
  is outside that feed's calendar.
* :func:`travel_times` runs RAPTOR (round-based public transit routing) from
  one origin to many destinations for one departure time;
  :func:`travel_times_by_departure` does the same for several departure slots
  at once (rRAPTOR: later slots' labels are reused for earlier slots).

Only the standard library is used.  Timetables are stored in ``array('i')``
columns (integer seconds since midnight of the service date, integer stop and
route indices): about 8 bytes per loaded stop_time, so a city feed with ~2M
stop_times rows fits comfortably in a small container.  Results are
deterministic.
"""

from __future__ import annotations

import csv
import io
import math
import zipfile
from array import array
from bisect import bisect_left
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, timedelta
from operator import le
from pathlib import Path
from typing import IO, Iterator, Sequence

__all__ = [
    "GeoPoint",
    "TransitNetwork",
    "covers",
    "load_network",
    "network_bbox",
    "travel_times",
    "travel_times_by_departure",
    "trips_arriving_by",
]

DAY_S = 86_400
_INF = 1 << 60
_EARTH_RADIUS_M = 6_371_000.0  # same radius as app.services.geo.haversine_m
_M_PER_DEG_LAT = _EARTH_RADIUS_M * math.pi / 180.0
_GRID_CELL_M = 500.0
_FALLBACK_MAX_WEEKS = 60
_REQUIRED_TABLES = ("stops.txt", "trips.txt", "stop_times.txt")


@dataclass(frozen=True)
class GeoPoint:
    """A WGS84 coordinate in decimal degrees."""

    lat: float
    lng: float


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in metres (copy of ``app.services.geo.haversine_m``)."""
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    )
    return 2 * _EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, a)))


def _walk_s(distance_m: float, speed_mps: float) -> int:
    """Walking seconds for a straight-line distance, rounded up."""
    return int(math.ceil(distance_m / speed_mps - 1e-9))


# --------------------------------------------------------------------------- #
# Network
# --------------------------------------------------------------------------- #


class TransitNetwork:
    """Timetable of one service date, laid out for RAPTOR.

    Built by :func:`load_network`; treat it as read-only.  Stops are numbered
    ``0..n_stops-1`` (only stops served on the date are kept) and routes
    ``0..n_routes-1``.  A route is a set of trips with an identical stop
    sequence that never overtake each other; its times are stored
    position-major, i.e. the departure of trip ``t`` at position ``p`` of
    route ``r`` is ``dep[route_time_off[r] + p * route_trip_count[r] + t]``,
    so the departures at one position are contiguous and sorted.

    Attributes:
        service_date: the date that was requested.
        service_dates: feed name -> service date actually used for that feed.
        fallback_feeds: feeds whose calendar did not cover ``service_date``
            and that use their latest date with the same weekday instead.
        stop_ids: ``"<feed name>:<stop_id>"`` per stop (namespaced per feed).
        n_trips: number of trip instances loaded (incl. frequency expansions
            and previous-day trips running past midnight).
    """

    __slots__ = (
        "service_date",
        "service_dates",
        "fallback_feeds",
        "stop_ids",
        "stop_lat",
        "stop_lng",
        "route_stop_off",
        "route_stops",
        "route_trip_count",
        "route_time_off",
        "arr",
        "dep",
        "stop_route_off",
        "stop_route_route",
        "stop_route_pos",
        "n_trips",
        "wheelchair",
        "_grid",
        "_cell_lat",
        "_cell_lng",
        "_footpath_cache",
    )

    def __init__(self) -> None:
        self.service_date: date = date.min
        self.service_dates: dict[str, date] = {}
        self.fallback_feeds: list[str] = []
        self.stop_ids: list[str] = []
        self.stop_lat = array("d")
        self.stop_lng = array("d")
        self.route_stop_off = array("i", [0])
        self.route_stops = array("i")
        self.route_trip_count = array("i")
        self.route_time_off = array("i")
        self.arr = array("i")
        self.dep = array("i")
        self.stop_route_off = array("i", [0])
        self.stop_route_route = array("i")
        self.stop_route_pos = array("i")
        self.n_trips = 0
        # Counts from the feeds: trips and stops marked accessible, and items marked not accessible.
        self.wheelchair = {"trips_ok": 0, "stops_ok": 0, "blocked": 0}
        self._grid: dict[tuple[int, int], list[int]] = {}
        self._cell_lat = 1.0
        self._cell_lng = 1.0
        self._footpath_cache: dict[tuple[float, float], tuple[array, array, array]] = {}

    @property
    def n_stops(self) -> int:
        """Number of stops served on the service date."""
        return len(self.stop_lat)

    @property
    def n_routes(self) -> int:
        """Number of RAPTOR routes (distinct non-overtaking stop patterns)."""
        return len(self.route_trip_count)

    @property
    def n_stop_times(self) -> int:
        """Number of stored (trip, stop) events."""
        return len(self.arr)

    def stats(self) -> dict[str, int]:
        """Sizes of the network and the bytes held by its timetable arrays."""
        arrays = (
            self.stop_lat, self.stop_lng, self.route_stop_off, self.route_stops,
            self.route_trip_count, self.route_time_off, self.arr, self.dep,
            self.stop_route_off, self.stop_route_route, self.stop_route_pos,
        )
        return {
            "stops": self.n_stops,
            "routes": self.n_routes,
            "trips": self.n_trips,
            "stop_times": self.n_stop_times,
            "timetable_bytes": sum(a.itemsize * len(a) for a in arrays),
        }

    # -- spatial index ------------------------------------------------------ #

    def _build_grid(self) -> None:
        grid: dict[tuple[int, int], list[int]] = {}
        if self.n_stops:
            mean_lat = sum(self.stop_lat) / self.n_stops
            self._cell_lat = _GRID_CELL_M / _M_PER_DEG_LAT
            self._cell_lng = self._cell_lat / max(math.cos(math.radians(mean_lat)), 0.05)
            cl, cg = self._cell_lat, self._cell_lng
            for s, (la, ln) in enumerate(zip(self.stop_lat, self.stop_lng)):
                grid.setdefault((math.floor(la / cl), math.floor(ln / cg)), []).append(s)
        self._grid = grid

    def _stops_within(self, lat: float, lng: float, radius_m: float) -> list[tuple[int, float]]:
        """``(stop, distance_m)`` for every stop within ``radius_m``, by stop index."""
        if radius_m < 0 or not self._grid:
            return []
        cl, cg = self._cell_lat, self._cell_lng
        ci, cj = math.floor(lat / cl), math.floor(lng / cg)
        dlat_deg = radius_m / _M_PER_DEG_LAT
        di = math.ceil(dlat_deg / cl)
        widest = math.cos(math.radians(min(89.9, abs(lat) + dlat_deg)))
        dj = math.ceil(radius_m / (_M_PER_DEG_LAT * max(widest, 1e-3)) / cg)
        grid, slat, slng = self._grid, self.stop_lat, self.stop_lng
        found: list[tuple[int, float]] = []
        for i in range(ci - di, ci + di + 1):
            for j in range(cj - dj, cj + dj + 1):
                cell = grid.get((i, j))
                if cell is None:
                    continue
                for s in cell:
                    d = _haversine_m(lat, lng, slat[s], slng[s])
                    if d <= radius_m:
                        found.append((s, d))
        found.sort()
        return found

    def _footpaths(self, radius_m: float, speed_mps: float) -> tuple[array, array, array]:
        """Stop-to-stop walking links within ``radius_m`` (CSR: offsets, targets, seconds).

        Computed once per (radius, speed) and cached on the network.
        """
        key = (float(radius_m), float(speed_mps))
        cached = self._footpath_cache.get(key)
        if cached is not None:
            return cached
        off, nbr, secs = array("i", [0]), array("i"), array("i")
        for s in range(self.n_stops):
            for q, d in self._stops_within(self.stop_lat[s], self.stop_lng[s], radius_m):
                if q != s:
                    nbr.append(q)
                    secs.append(_walk_s(d, speed_mps))
            off.append(len(nbr))
        if len(self._footpath_cache) >= 4:
            self._footpath_cache.clear()
        self._footpath_cache[key] = (off, nbr, secs)
        return off, nbr, secs


# --------------------------------------------------------------------------- #
# GTFS reading
# --------------------------------------------------------------------------- #


class _GtfsSource:
    """Read-only access to the ``.txt`` tables of one feed (directory or zip).

    Tables may sit at the root or inside a subfolder (e.g. ``GtfsFiles/``);
    the shallowest copy of each table name wins.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self._zip: zipfile.ZipFile | None = None
        self._members: dict[str, str | Path] = {}
        depth_of: dict[str, int] = {}

        def offer(name: str, depth: int, member: str | Path) -> None:
            base = name.lower()
            if base.endswith(".txt") and (base not in depth_of or depth < depth_of[base]):
                depth_of[base] = depth
                self._members[base] = member

        if path.is_dir():
            for file in sorted(path.rglob("*.txt")):
                rel = file.relative_to(path).parts
                if file.is_file() and len(rel) <= 3 and not any(p.startswith(".") for p in rel):
                    offer(file.name, len(rel) - 1, file)
        elif path.is_file():
            try:
                self._zip = zipfile.ZipFile(path)
            except zipfile.BadZipFile as exc:
                raise ValueError(f"{path} is not a GTFS directory or zip file") from exc
            for info in self._zip.infolist():
                name = info.filename
                parts = name.split("/")
                if info.is_dir() or parts[0] == "__MACOSX" or any(p.startswith(".") for p in parts):
                    continue
                offer(parts[-1], len(parts) - 1, name)
        else:
            raise FileNotFoundError(path)

        missing = [t for t in _REQUIRED_TABLES if t not in self._members]
        if missing:
            self.close()
            raise ValueError(f"{path}: missing GTFS tables {', '.join(missing)}")

    def open(self, table: str) -> IO[str] | None:
        member = self._members.get(table)
        if member is None:
            return None
        if self._zip is not None:
            raw = self._zip.open(str(member))
            return io.TextIOWrapper(raw, encoding="utf-8-sig", errors="replace", newline="")
        return open(member, encoding="utf-8-sig", errors="replace", newline="")

    def close(self) -> None:
        if self._zip is not None:
            self._zip.close()
            self._zip = None

    def __enter__(self) -> _GtfsSource:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()


@contextmanager
def _table(src: _GtfsSource, name: str) -> Iterator[tuple[dict[str, int], Iterator[list[str]]] | None]:
    """Yield ``(column index by name, csv row iterator)`` or ``None`` if absent/empty."""
    fh = src.open(name)
    if fh is None:
        yield None
        return
    try:
        reader = csv.reader(fh)
        header = next(reader, None)
        if not header:
            yield None
        else:
            cols = {h.strip().lstrip("\ufeff").lower(): i for i, h in enumerate(header)}
            yield cols, reader
    finally:
        fh.close()


def _cell(row: list[str], idx: int | None) -> str:
    return row[idx].strip() if idx is not None and idx < len(row) else ""


def _parse_time(text: str) -> int:
    """``H:MM:SS`` (hours may exceed 24) -> seconds; ``-1`` if empty/invalid."""
    if not text:
        return -1
    parts = text.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 3600 + int(parts[1]) * 60
    except ValueError:
        pass
    return -1


def _ymd(day: date) -> int:
    return day.year * 10_000 + day.month * 100 + day.day


def _from_ymd(value: int) -> date:
    return date(value // 10_000, value // 100 % 100, value % 100)


class _Calendar:
    """calendar.txt + calendar_dates.txt of one feed."""

    def __init__(self, src: _GtfsSource) -> None:
        self.weekly: list[tuple[str, int, int, tuple[bool, ...]]] = []
        self.exceptions: dict[int, list[tuple[str, int]]] = {}
        days = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        with _table(src, "calendar.txt") as tbl:
            if tbl is not None:
                cols, rows = tbl
                c_sid, c_start, c_end = cols.get("service_id"), cols.get("start_date"), cols.get("end_date")
                c_days = [cols.get(d) for d in days]
                for row in rows:
                    try:
                        start, end = int(_cell(row, c_start)), int(_cell(row, c_end))
                    except ValueError:
                        continue
                    flags = tuple(_cell(row, c) == "1" for c in c_days)
                    self.weekly.append((_cell(row, c_sid), start, end, flags))
        with _table(src, "calendar_dates.txt") as tbl:
            if tbl is not None:
                cols, rows = tbl
                c_sid, c_date, c_type = cols.get("service_id"), cols.get("date"), cols.get("exception_type")
                for row in rows:
                    try:
                        day, kind = int(_cell(row, c_date)), int(_cell(row, c_type))
                    except ValueError:
                        continue
                    self.exceptions.setdefault(day, []).append((_cell(row, c_sid), kind))

    def active(self, day: date) -> set[str]:
        """service_ids running on ``day``."""
        di, wd = _ymd(day), day.weekday()
        running = {sid for sid, start, end, flags in self.weekly if start <= di <= end and flags[wd]}
        for sid, kind in self.exceptions.get(di, ()):
            if kind == 1:
                running.add(sid)
            elif kind == 2:
                running.discard(sid)
        return running

    def date_range(self) -> tuple[date, date] | None:
        """First and last date covered by calendar.txt or added in calendar_dates.txt."""
        bounds = [v for _, start, end, _ in self.weekly for v in (start, end)]
        bounds += [d for d, rows in self.exceptions.items() if any(kind == 1 for _, kind in rows)]
        try:
            return _from_ymd(min(bounds)), _from_ymd(max(bounds))
        except ValueError:  # empty, or malformed dates
            return None

    def effective_date(self, requested: date) -> date:
        """``requested`` if inside the feed's range, else the latest same-weekday date in range.

        Prefers a date with service and without calendar_dates exceptions
        (i.e. a regular day, not a holiday).
        """
        rng = self.date_range()
        if rng is None or rng[0] <= requested <= rng[1]:
            return requested
        first, last = rng
        latest = last - timedelta(days=(last.weekday() - requested.weekday()) % 7)
        if latest < first:
            return requested
        for regular_only in (True, False):
            day = latest
            for _ in range(_FALLBACK_MAX_WEEKS):
                if day < first:
                    break
                if (not regular_only or _ymd(day) not in self.exceptions) and self.active(day):
                    return day
                day -= timedelta(days=7)
        return latest


# --------------------------------------------------------------------------- #
# Network building
# --------------------------------------------------------------------------- #


def _fill_missing_times(stops: list[int], times: list[int], lat: array, lng: array) -> tuple[int, int] | None:
    """Interpolate empty (``-1``) times by straight-line distance, in place.

    Returns the first and last index with a known time (leading/trailing
    unknown rows are unusable), or ``None`` if fewer than two are known.
    """
    known = [k for k, v in enumerate(times) if v >= 0]
    if len(known) < 2:
        return None
    for i, j in zip(known, known[1:]):
        if j - i < 2:
            continue
        cum = [0.0]
        for k in range(i, j):
            a, b = stops[k], stops[k + 1]
            cum.append(cum[-1] + _haversine_m(lat[a], lng[a], lat[b], lng[b]))
        span, t0, dt = cum[-1], times[i], times[j] - times[i]
        for step, k in enumerate(range(i + 1, j), start=1):
            frac = cum[step] / span if span > 0 else step / (j - i)
            times[k] = t0 + int(round(dt * frac))
    return known[0], known[-1]


def _make_monotone(arr: list[int], dep: list[int]) -> None:
    """Fix decreasing times in place (arrival <= departure <= next arrival)."""
    prev = -_INF
    for k in range(len(arr)):
        a = arr[k]
        if a < prev:
            arr[k] = a = prev
        d = dep[k]
        if d < a:
            dep[k] = d = a
        prev = d


def _is_monotone(arr: list[int], dep: list[int]) -> bool:
    return all(map(le, arr, dep)) and all(map(le, dep, arr[1:]))


def _fifo_groups(trips: list[tuple[array, array]]) -> list[list[tuple[array, array]]]:
    """Split trips (sorted by first departure) into groups where none overtakes another."""
    groups: list[list[tuple[array, array]]] = []
    for trip in trips:
        a, d = trip
        for group in groups:
            la, ld = group[-1]
            if all(map(le, la, a)) and all(map(le, ld, d)):
                group.append(trip)
                break
        else:
            groups.append([trip])
    return groups


class _Builder:
    """Accumulates trips of several feeds, then lays them out as a TransitNetwork."""

    def __init__(self, accessible: bool = False) -> None:
        self.accessible = accessible
        self.wheelchair = {"trips_ok": 0, "stops_ok": 0, "blocked": 0}
        self.lat = array("d")
        self.lng = array("d")
        self.ids: list[str] = []
        self.patterns: dict[tuple[int, ...], list[tuple[array, array]]] = {}
        self.n_trips = 0

    # -- per feed ----------------------------------------------------------- #

    def _not_accessible(self, value: str, counter: str) -> bool:
        """Count a GTFS wheelchair value (1 yes, 2 no, else unknown); True when the item must be left out."""
        if value == "1":
            self.wheelchair[counter] += 1
        elif value == "2":
            self.wheelchair["blocked"] += 1
            return self.accessible
        return False

    def add_feed(self, src: _GtfsSource, feed: str, requested: date) -> date:
        """Load the trips of one feed for ``requested`` (or its fallback date)."""
        calendar = _Calendar(src)
        day = calendar.effective_date(requested)
        today, yesterday = calendar.active(day), calendar.active(day - timedelta(days=1))
        if not today and not yesterday:
            return day

        trip_index: dict[str, int] = {}
        flags = bytearray()  # bit 0: runs on day, bit 1: runs on the day before
        with _table(src, "trips.txt") as tbl:
            if tbl is None:
                return day
            cols, rows = tbl
            c_trip, c_sid, c_wheel = cols.get("trip_id"), cols.get("service_id"), cols.get("wheelchair_accessible")
            for row in rows:
                sid = _cell(row, c_sid)
                f = (sid in today) | ((sid in yesterday) << 1)
                tid = _cell(row, c_trip)
                if f and tid and tid not in trip_index:
                    if self._not_accessible(_cell(row, c_wheel), "trips_ok"):
                        continue
                    trip_index[tid] = len(flags)
                    flags.append(f)
        if not flags:
            return day

        starts: dict[int, list[int]] = {}  # frequencies.txt: trip -> instance start times
        with _table(src, "frequencies.txt") as tbl:
            if tbl is not None:
                cols, rows = tbl
                c_trip, c_s, c_e, c_h = (cols.get(k) for k in ("trip_id", "start_time", "end_time", "headway_secs"))
                for row in rows:
                    ti = trip_index.get(_cell(row, c_trip))
                    begin, end = _parse_time(_cell(row, c_s)), _parse_time(_cell(row, c_e))
                    try:
                        headway = int(_cell(row, c_h))
                    except ValueError:
                        continue
                    if ti is None or begin < 0 or end < 0 or headway <= 0:
                        continue
                    starts.setdefault(ti, []).extend(range(begin, end, headway))

        stop_map: dict[str, int] = {}
        with _table(src, "stops.txt") as tbl:
            if tbl is not None:
                cols, rows = tbl
                c_id, c_lat, c_lng = cols.get("stop_id"), cols.get("stop_lat"), cols.get("stop_lon")
                c_wheel = cols.get("wheelchair_boarding")
                for row in rows:
                    sid = _cell(row, c_id)
                    try:
                        la, ln = float(_cell(row, c_lat)), float(_cell(row, c_lng))
                    except ValueError:
                        continue
                    if not sid or sid in stop_map or not (-90 <= la <= 90 and -180 <= ln <= 180):
                        continue
                    if self._not_accessible(_cell(row, c_wheel), "stops_ok"):
                        continue  # vehicles pass this stop, but nobody gets on or off here
                    stop_map[sid] = len(self.lat)
                    self.lat.append(la)
                    self.lng.append(ln)
                    self.ids.append(f"{feed}:{sid}")

        # Trips that only ran on the previous day matter only after midnight:
        # store just their rows at/after 24:00:00 (unless frequency-based).
        late_only = bytearray(1 if f == 2 and ti not in starts else 0 for ti, f in enumerate(flags))
        cols_ = self._read_stop_times(src, trip_index, stop_map, late_only)
        if cols_ is None:
            return day
        col_trip, col_seq, col_stop, col_time_a, col_time_d, groups = cols_

        lat, lng = self.lat, self.lng
        for ti, rows in groups:
            idx = list(rows)
            seqs = [col_seq[i] for i in idx]
            if seqs != sorted(seqs):
                idx.sort(key=col_seq.__getitem__)
            stops = [col_stop[i] for i in idx]
            arr = [col_time_a[i] for i in idx]
            dep = [col_time_d[i] for i in idx]
            if min(dep) < 0:
                span = _fill_missing_times(stops, dep, lat, lng)
                if span is None:
                    continue
                lo, hi = span
                for k in range(lo, hi + 1):
                    if arr[k] < 0:
                        arr[k] = dep[k]
                stops, arr, dep = stops[lo : hi + 1], arr[lo : hi + 1], dep[lo : hi + 1]
            if len(stops) < 2:
                continue
            if not _is_monotone(arr, dep):
                _make_monotone(arr, dep)
            shifts = [s - dep[0] for s in starts[ti]] if ti in starts else [0]
            f = flags[ti]
            if f & 1:
                for shift in shifts:
                    self._emit(stops, arr, dep, shift, cut=False)
            if f & 2:
                for shift in shifts:
                    self._emit(stops, arr, dep, shift - DAY_S, cut=True)
        return day

    def _read_stop_times(self, src, trip_index, stop_map, late_only):
        """Stream stop_times.txt into int columns; keep rows of active trips only."""
        with _table(src, "stop_times.txt") as tbl:
            if tbl is None:
                return None
            cols, rows = tbl
            try:
                c_trip, c_stop, c_seq = cols["trip_id"], cols["stop_id"], cols["stop_sequence"]
                c_arr, c_dep = cols["arrival_time"], cols["departure_time"]
            except KeyError as exc:
                raise ValueError(f"{src.path}: stop_times.txt lacks column {exc}") from exc
            width = max(c_trip, c_stop, c_seq, c_arr, c_dep) + 1
            col_trip, col_seq, col_stop = array("i"), array("i"), array("i")
            col_a, col_d = array("i"), array("i")
            run_trip, run_start = array("i"), array("i")
            seen = bytearray(len(late_only))
            contiguous = True
            last = -1
            trip_get, stop_get = trip_index.get, stop_map.get
            cache: dict[str, int] = {"": -1}
            cache_get = cache.get
            for row in rows:
                if len(row) < width:
                    if not row:
                        continue
                    row = row + [""] * (width - len(row))
                ti = trip_get(row[c_trip].strip())
                if ti is None:
                    continue
                si = stop_get(row[c_stop].strip())
                if si is None:
                    continue
                text = row[c_arr].strip()
                a = cache_get(text)
                if a is None:
                    a = cache[text] = _parse_time(text)
                text = row[c_dep].strip()
                d = cache_get(text)
                if d is None:
                    d = cache[text] = _parse_time(text)
                if a < 0:
                    a = d
                elif d < 0:
                    d = a
                if late_only[ti] and 0 <= d < DAY_S:
                    continue
                try:
                    seq = int(row[c_seq])
                except ValueError:
                    try:
                        seq = int(float(row[c_seq]))
                    except ValueError:
                        continue
                if ti != last:
                    if seen[ti]:
                        contiguous = False
                    seen[ti] = 1
                    last = ti
                    run_trip.append(ti)
                    run_start.append(len(col_trip))
                col_trip.append(ti)
                col_seq.append(seq)
                col_stop.append(si)
                col_a.append(a)
                col_d.append(d)

        n = len(col_trip)
        if contiguous:
            ends = list(run_start[1:]) + [n]
            groups = [(t, range(s, e)) for t, s, e in zip(run_trip, run_start, ends)]
        else:  # counting sort of row indices by trip
            counts = array("i", [0]) * (len(late_only) + 1)
            for t in col_trip:
                counts[t + 1] += 1
            for i in range(len(late_only)):
                counts[i + 1] += counts[i]
            pos = array("i", counts)
            order = array("i", [0]) * n
            for i, t in enumerate(col_trip):
                order[pos[t]] = i
                pos[t] += 1
            groups = [
                (t, order[counts[t] : counts[t + 1]])
                for t in range(len(late_only))
                if counts[t + 1] > counts[t]
            ]
        return col_trip, col_seq, col_stop, col_a, col_d, groups

    def _emit(self, stops: list[int], arr: list[int], dep: list[int], shift: int, cut: bool) -> None:
        """Add one trip instance (times + ``shift``).  ``cut`` drops rows before 00:00."""
        k0 = 0
        if cut:
            n = len(dep)
            while k0 < n and dep[k0] + shift < 0:
                k0 += 1
            if n - k0 < 2:
                return
        key = tuple(stops[k0:]) if k0 else tuple(stops)
        if shift or k0:
            a = array("i", [x + shift for x in arr[k0:]])
            d = array("i", [x + shift for x in dep[k0:]])
        else:
            a, d = array("i", arr), array("i", dep)
        bucket = self.patterns.get(key)
        if bucket is None:
            self.patterns[key] = bucket = []
        bucket.append((a, d))
        self.n_trips += 1

    # -- final layout ------------------------------------------------------- #

    def build(self) -> TransitNetwork:
        net = TransitNetwork()
        route_stops, route_stop_off = net.route_stops, net.route_stop_off
        arr_out, dep_out = net.arr, net.dep
        for key in list(self.patterns):
            trips = self.patterns.pop(key)
            trips.sort(key=lambda tr: (tr[1][0], tr[0][-1]))
            for group in _fifo_groups(trips):
                net.route_time_off.append(len(arr_out))
                net.route_trip_count.append(len(group))
                route_stops.extend(key)
                route_stop_off.append(len(route_stops))
                if len(group) == 1:
                    arr_out.extend(group[0][0])
                    dep_out.extend(group[0][1])
                else:
                    for column in zip(*(tr[0] for tr in group)):
                        arr_out.extend(column)
                    for column in zip(*(tr[1] for tr in group)):
                        dep_out.extend(column)
        net.n_trips = self.n_trips
        net.wheelchair = dict(self.wheelchair)

        # Keep only served stops, renumbered compactly (feed order, then stops.txt order).
        served = sorted(set(route_stops))
        remap = array("i", [-1]) * len(self.lat)
        for new, old in enumerate(served):
            remap[old] = new
        net.route_stops = array("i", [remap[s] for s in route_stops])
        net.stop_lat = array("d", [self.lat[s] for s in served])
        net.stop_lng = array("d", [self.lng[s] for s in served])
        net.stop_ids = [self.ids[s] for s in served]

        # stop -> (route, position) incidences; last positions are never boarded.
        n = net.n_stops
        counts = array("i", [0]) * (n + 1)
        rs, off = net.route_stops, net.route_stop_off
        for r in range(net.n_routes):
            for p in range(off[r], off[r + 1] - 1):
                counts[rs[p] + 1] += 1
        for i in range(n):
            counts[i + 1] += counts[i]
        pos = array("i", counts)
        total = counts[n]
        inc_route, inc_pos = array("i", [0]) * total, array("i", [0]) * total
        for r in range(net.n_routes):
            base = off[r]
            for p in range(base, off[r + 1] - 1):
                s = rs[p]
                inc_route[pos[s]] = r
                inc_pos[pos[s]] = p - base
                pos[s] += 1
        net.stop_route_off, net.stop_route_route, net.stop_route_pos = counts, inc_route, inc_pos
        net._build_grid()
        return net


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #


def feed_service(path: str | Path, day: date) -> tuple[date, tuple[frozenset[str], frozenset[str]], bool]:
    """Read only the calendar: the date whose timetable is used, its running services (that day and the
    day before) and whether the feed has its own exceptions for the requested day."""
    with _GtfsSource(Path(path)) as src:
        calendar = _Calendar(src)
        used = calendar.effective_date(day)
        return used, (frozenset(calendar.active(used)), frozenset(calendar.active(used - timedelta(days=1)))), _ymd(day) in calendar.exceptions


def last_day(path: str | Path) -> date | None:
    """The last day the calendar of a feed covers."""
    with _GtfsSource(Path(path)) as src:
        covered = _Calendar(src).date_range()
    return covered[1] if covered else None


def load_network(paths: Sequence[str | Path] | str | Path, service_date: date, accessible: bool = False,
                 dates: dict[str, date] | None = None) -> TransitNetwork:
    """Load one or more GTFS feeds into a single network for ``service_date``.

    Each path is a feed directory or ``.zip`` (tables at the root or inside a
    subfolder).  Only trips whose service runs on the date (calendar.txt plus
    calendar_dates.txt exceptions) are kept, plus the after-midnight part of
    the previous day's trips (times >= 24:00:00), shifted by -24 h.
    frequencies.txt trips are expanded into individual departures.

    A feed whose calendar does not cover ``service_date`` uses its latest date
    with the same weekday instead (preferring a regular day with service); see
    ``net.service_dates`` and ``net.fallback_feeds``.  Stop and trip ids are
    namespaced per feed (feed name = file/directory name); ``dates`` can ask a feed, by that name, for
    another date; feeds are connected
    only by walking between nearby stops.  With ``accessible``, trips and stops marked as not
    wheelchair accessible are left out; ``net.wheelchair`` counts what the feeds say.

    Raises FileNotFoundError / ValueError for missing or malformed feeds.
    """
    if isinstance(paths, (str, Path)):
        paths = [paths]
    builder = _Builder(accessible)
    service_dates: dict[str, date] = {}
    for raw in paths:
        path = Path(raw)
        name = path.name or str(path)
        if name in service_dates:
            name = str(path)
        k = 2
        base_name = name
        while name in service_dates:
            name = f"{base_name}#{k}"
            k += 1
        with _GtfsSource(path) as src:
            service_dates[name] = builder.add_feed(src, name, (dates or {}).get(name, service_date))
    net = builder.build()
    net.service_date = service_date
    net.service_dates = service_dates
    net.fallback_feeds = [name for name, used in service_dates.items() if used != service_date]
    return net


def network_bbox(net: TransitNetwork) -> tuple[float, float, float, float]:
    """``(min_lat, min_lng, max_lat, max_lng)`` of the served stops.

    Raises ValueError if the network has no stops (nothing runs that day).
    """
    if not net.n_stops:
        raise ValueError("transit network has no served stops")
    return min(net.stop_lat), min(net.stop_lng), max(net.stop_lat), max(net.stop_lng)


def covers(net: TransitNetwork, point: GeoPoint, max_access_m: float = 600) -> bool:
    """True if a stop served on the network's date is within ``max_access_m`` of ``point``."""
    return bool(net._stops_within(point.lat, point.lng, max_access_m))


def travel_times(
    net: TransitNetwork,
    origin: GeoPoint,
    destinations: list[GeoPoint],
    depart_seconds: int,
    max_transfers: int = 3,
    max_walk_m: float = 600,
    walk_speed_mps: float = 1.25,
    transfer_radius_m: float = 250,
    horizon_s: int = 3 * 3600,
) -> list[int | None]:
    """Door-to-door transit seconds from ``origin`` to each destination.

    ``depart_seconds`` is seconds since midnight of the network's service date
    (values >= 86400 are allowed).  Each result is the earliest arrival minus
    the departure: walk to a stop (<= ``max_walk_m``) + wait + rides with at
    most ``max_transfers`` transfers (walking up to ``transfer_radius_m``
    between stops) + walk from the last stop (<= ``max_walk_m``) — or the
    straight-line walking time if walking directly is faster.  ``None`` if
    neither arrives within ``horizon_s``.  Walking distances are great-circle
    distances at ``walk_speed_mps``.
    """
    return travel_times_by_departure(
        net, origin, destinations, [depart_seconds],
        max_transfers=max_transfers, max_walk_m=max_walk_m, walk_speed_mps=walk_speed_mps,
        transfer_radius_m=transfer_radius_m, horizon_s=horizon_s,
    )[0]


def travel_times_by_departure(
    net: TransitNetwork,
    origin: GeoPoint,
    destinations: list[GeoPoint],
    depart_seconds: Sequence[int],
    max_transfers: int = 3,
    max_walk_m: float = 600,
    walk_speed_mps: float = 1.25,
    transfer_radius_m: float = 250,
    horizon_s: int = 3 * 3600,
) -> list[list[int | None]]:
    """:func:`travel_times` for several departure slots: ``result[i][j]`` is slot ``i`` -> destination ``j``.

    Gives the same numbers as calling :func:`travel_times` per slot, but runs
    rRAPTOR (latest slot first, reusing its labels as upper bounds), which is
    cheaper for a meeting time window.
    """
    departs = [int(t) for t in depart_seconds]
    if not destinations or not departs:
        return [[None] * len(destinations) for _ in departs]
    by_depart = {
        t0: [b - t0 if b - t0 <= horizon_s else None for b in best]
        for t0, best, _ in _arrivals(net, origin, destinations, sorted(set(departs), reverse=True),
                                  max_transfers, max_walk_m, walk_speed_mps, transfer_radius_m, horizon_s)
    }
    return [list(by_depart[t]) for t in departs]


def trips_arriving_by(
    net: TransitNetwork,
    origin: GeoPoint,
    destinations: list[GeoPoint],
    arrive_seconds: Sequence[int],
    max_transfers: int = 3,
    max_walk_m: float = 600,
    walk_speed_mps: float = 1.25,
    transfer_radius_m: float = 250,
    horizon_s: int = 3 * 3600,
    step_s: int = 300,
    max_early_s: int = 3600,
    max_direct_walk_s: int | None = None,
) -> list[list[tuple[int, int, int] | None]]:
    """Trips that reach each destination *by* each arrival time: ``result[i][j]`` is ``(travel s, depart s, rides)``.

    ``rides`` counts the vehicles boarded; 0 means walking the whole way.  The departure is the latest one on a ``step_s`` grid that still arrives in time, so a person
    can be told when to leave.  ``None`` when nothing arrives within ``max_early_s`` before the
    requested time (nobody should have to wait at the venue for hours) or the trip is longer than
    ``horizon_s``.  Walking the whole way counts only up to ``max_direct_walk_s`` (default: the
    horizon).  Departures are scanned from the latest backwards and the scan stops as soon as
    every (time, destination) pair is settled.
    """
    if step_s <= 0 or max_early_s < 0:
        raise ValueError("step_s must be > 0 and max_early_s >= 0")
    targets = sorted({int(t) for t in arrive_seconds})
    found: dict[int, list[tuple[int, int, int] | None]] = {t: [None] * len(destinations) for t in targets}
    if targets and destinations:
        earliest = max(0, targets[0] - horizon_s - max_early_s)
        grid = range(targets[-1], earliest - 1, -step_s)
        # Latest target not settled yet; a place without any stop or walk in range never will be.
        walk_m = (horizon_s if max_direct_walk_s is None else max_direct_walk_s) * walk_speed_mps
        open_until = [len(targets) - 1 if net._stops_within(d.lat, d.lng, max_walk_m)
                      or _haversine_m(origin.lat, origin.lng, d.lat, d.lng) <= walk_m else -1 for d in destinations]
        for t0, best, rides in _arrivals(net, origin, destinations, grid, max_transfers, max_walk_m,
                                  walk_speed_mps, transfer_radius_m, horizon_s, max_direct_walk_s):
            pending = False
            for j, arrival in enumerate(best):  # arrivals only get earlier as t0 decreases
                i = open_until[j]
                while i >= 0 and arrival <= targets[i]:
                    if arrival - t0 <= horizon_s and targets[i] - arrival <= max_early_s:
                        found[targets[i]][j] = (arrival - t0, t0, rides[j])
                    i -= 1
                while i >= 0 and t0 < targets[i] - horizon_s - max_early_s:
                    i -= 1
                open_until[j] = i
                pending = pending or i >= 0
            if not pending:
                break
    return [list(found[int(t)]) for t in arrive_seconds]


def _arrivals(net, origin, destinations, departs_latest_first, max_transfers, max_walk_m, walk_speed_mps,
              transfer_radius_m, horizon_s, max_direct_walk_s=None):
    """rRAPTOR: yield ``(depart, earliest arrival, vehicles boarded)`` per destination, for descending departures.

    The yielded lists are reused between departures; read them before advancing.
    """
    if max_transfers < 0 or walk_speed_mps <= 0 or horizon_s < 0:
        raise ValueError("max_transfers and horizon_s must be >= 0, walk_speed_mps > 0")
    n_dest = len(destinations)

    speed = walk_speed_mps
    direct = [_walk_s(_haversine_m(origin.lat, origin.lng, d.lat, d.lng), speed) for d in destinations]
    access = [(s, _walk_s(m, speed)) for s, m in net._stops_within(origin.lat, origin.lng, max_walk_m)]
    egress = [
        [(s, _walk_s(m, speed)) for s, m in net._stops_within(d.lat, d.lng, max_walk_m)]
        for d in destinations
    ]
    use_transit = bool(access) and any(egress)

    rounds = max_transfers + 1
    n = net.n_stops
    if use_transit:
        fp_off, fp_nbr, fp_secs = net._footpaths(transfer_radius_m, speed)
        # tau[k][s]: earliest arrival at s with <= k rides (on foot or by ride);
        # rtau[k][s]: earliest arrival *by ride* with <= k rides.  Transfer
        # walks start only from ride arrivals, so they need their own label:
        # a ride arrival that is later than an on-foot arrival can still be
        # the best start of a transfer walk.
        tau = [[_INF] * n for _ in range(rounds + 1)]
        rtau = [[_INF] * n for _ in range(rounds + 1)]
        touched_flag = bytearray(n)
        mark_flag = bytearray(n)
        ride_flag = bytearray(n)
        rs_off, rstops = net.route_stop_off, net.route_stops
        r_trips, r_toff = net.route_trip_count, net.route_time_off
        ARR, DEP = net.arr, net.dep
        sr_off, sr_route, sr_pos = net.stop_route_off, net.stop_route_route, net.stop_route_pos

    walk_limit = horizon_s if max_direct_walk_s is None else min(horizon_s, max_direct_walk_s)
    best = [_INF] * n_dest  # earliest arrival per destination (valid for every earlier slot too)
    rides = [0] * n_dest  # vehicles boarded on the way to that arrival
    for t0 in departs_latest_first:
        limit = t0 + horizon_s + 1  # labels must be < limit, i.e. arrive within the horizon
        for j, w in enumerate(direct):
            if w <= walk_limit and t0 + w < best[j]:
                best[j] = t0 + w
                rides[j] = 0

        if use_transit:
            bound = min(limit, max(best))
            tau0 = tau[0]
            marked: list[int] = []
            for s, w in access:
                a = t0 + w
                if a < tau0[s] and a < bound:
                    tau0[s] = a
                    marked.append(s)
            touched = list(marked)  # stops whose labels changed in this slot, any round
            for s in touched:
                touched_flag[s] = 1

            done_round = 0
            for k in range(1, rounds + 1):
                if not marked:
                    break
                prev, cur = tau[k - 1], tau[k]
                rprev, rcur = rtau[k - 1], rtau[k]
                for s in touched:  # keep labels monotone: round k <= round k-1
                    if prev[s] < cur[s]:
                        cur[s] = prev[s]
                    if rprev[s] < rcur[s]:
                        rcur[s] = rprev[s]

                queue: dict[int, int] = {}  # route -> earliest marked position
                for s in marked:
                    for e in range(sr_off[s], sr_off[s + 1]):
                        r, p = sr_route[e], sr_pos[e]
                        q = queue.get(r)
                        if q is None or p < q:
                            queue[r] = p

                new_marked: list[int] = []  # stops whose tau improved (boardable next round)
                rode: list[int] = []  # stops whose ride label improved (footpath sources)
                for r, start in queue.items():
                    soff = rs_off[r]
                    S = rs_off[r + 1] - soff
                    T = r_trips[r]
                    col = r_toff[r] + start * T
                    t = -1
                    for p in range(start, S):
                        s = rstops[soff + p]
                        if t >= 0:
                            a = ARR[col + t]
                            if a < rcur[s] and a < bound:  # rcur[s] >= cur[s] always
                                rcur[s] = a
                                if not ride_flag[s]:
                                    ride_flag[s] = 1
                                    rode.append(s)
                                if a < cur[s]:
                                    cur[s] = a
                                    if not mark_flag[s]:
                                        mark_flag[s] = 1
                                        new_marked.append(s)
                        tp = prev[s]
                        if tp < bound and p + 1 < S:
                            if t < 0:
                                i = bisect_left(DEP, tp, col, col + T)
                                if i < col + T:
                                    t = i - col
                            elif t > 0 and DEP[col + t - 1] >= tp:
                                t = bisect_left(DEP, tp, col, col + t) - col
                        col += T

                for s in rode:  # transfer walks from this round's ride arrivals
                    ride_flag[s] = 0
                    a0 = rcur[s]
                    for e in range(fp_off[s], fp_off[s + 1]):
                        q = fp_nbr[e]
                        a = a0 + fp_secs[e]
                        if a < cur[q] and a < bound:
                            cur[q] = a
                            if not mark_flag[q]:
                                mark_flag[q] = 1
                                new_marked.append(q)
                    if not touched_flag[s]:
                        touched_flag[s] = 1
                        touched.append(s)
                for s in new_marked:
                    mark_flag[s] = 0
                    if not touched_flag[s]:
                        touched_flag[s] = 1
                        touched.append(s)

                for j, stops_j in enumerate(egress):
                    bj = best[j]
                    for s, w in stops_j:
                        a = cur[s] + w
                        if a < bj:
                            bj = a
                            rides[j] = k
                    best[j] = bj
                bound = min(limit, max(best))
                marked = new_marked
                done_round = k

            for k in range(done_round + 1, rounds + 1):  # rounds this slot did not reach
                prev, cur = tau[k - 1], tau[k]
                rprev, rcur = rtau[k - 1], rtau[k]
                for s in touched:
                    if prev[s] < cur[s]:
                        cur[s] = prev[s]
                    if rprev[s] < rcur[s]:
                        rcur[s] = rprev[s]
            for s in touched:
                touched_flag[s] = 0

        yield t0, best, rides
