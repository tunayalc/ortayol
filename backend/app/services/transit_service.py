"""Meeting-time windows: transit trips that arrive by each possible meeting time, from open GTFS.

Cities: the metropolitan municipalities that publish official, openly licensed GTFS (December
2026: İzmir, Konya, Gaziantep, Kocaeli; İstanbul's İETT set has corrupted coordinates and Ankara
publishes none). The server keeps one zip per feed in TRANSIT_DATA_DIR and refreshes them weekly. Travel times are computed locally, so trying
several meeting times costs no Google calls. Feeds whose timetable ended long before the requested
date are left out rather than used with stale times.
"""
from __future__ import annotations

import asyncio
import csv
import logging
import threading
import time
import zipfile
import zlib
from collections import OrderedDict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import NamedTuple

import httpx

from ..config import get_settings
from ..db import _database_path
from ..schemas import PlaceCandidate, Scenario, TimeWindow
from . import session_store, transit_gtfs
from .geo import synthetic_duration_seconds
from .transit_gtfs import GeoPoint

log = logging.getLogger(__name__)

CITIES = {
    "izmir": {
        "name": "İzmir",
        # Rough bounds of the metropolitan area: a cheap check before loading the timetable.
        "bbox": (37.80, 26.20, 39.40, 28.50),
        "feeds": {
            "bus-eshot-gtfs.zip": "https://www.eshot.gov.tr/gtfs/bus-eshot-gtfs.zip",
            "rail-metro-gtfs.zip": "https://www.izmirmetro.com.tr/gtfs/rail-metro-gtfs.zip",
            "rail-tramizmir-gtfs.zip": "https://www.tramizmir.com/gtfs/rail-tramizmir-gtfs.zip",
            # Published but out of date (service ended 2025-01-01): kept so it returns when renewed;
            # the stale check below leaves it out until then.
            "rail-izban-gtfs.zip": "https://www.izban.com.tr/gtfs/rail-izban-gtfs.zip",
        },
        "attribution": "İzmir Büyükşehir Belediyesi Açık Veri",
    },
    "konya": {
        "name": "Konya",
        "bbox": (36.65, 31.20, 39.30, 34.45),
        "feeds": {
            # Every release gets a new file name, so the latest zip is looked up in the CKAN package.
            "konya-gtfs.zip": {"ckan": "https://acikveri.konya.bel.tr", "package": "toplu-tasima-gtfs-verileri"},
        },
        "attribution": "Konya Büyükşehir Belediyesi Açık Veri",
    },
    "gaziantep": {
        "name": "Gaziantep",
        "bbox": (36.75, 36.45, 37.55, 38.05),
        "feeds": {
            "gaziantep-gtfs.zip": "https://acikveri.gaziantep.bel.tr/dataset/12d26c98-edc5-4be3-8988-c753764b84f4/resource/b3254aa0-359e-4b7c-87a3-d5d56ad27353/download/gtfs.zip",
        },
        "attribution": "Gaziantep Büyükşehir Belediyesi Açık Veri",
    },
    "kocaeli": {
        "name": "Kocaeli",
        "bbox": (40.40, 29.20, 41.25, 30.40),
        "feeds": {
            # Published as separate tables, not a zip: downloaded one by one and zipped here.
            "kocaeli-gtfs.zip": {"files": {
                name: f"https://veri.kocaeli.bel.tr/api/public/OpenDataPublic/attachments/{key}/download/{name}"
                for name, key in (
                    ("agency.txt", "344d10cf-d76f-4f90-8177-8a301eeb770d"),
                    ("calendar.txt", "8e8ac8ce-3360-4eda-93d4-de7ee044c493"),
                    ("routes.txt", "530dbd19-7a00-4551-a445-8fb84694e619"),
                    ("stops.txt", "f767ade4-85f7-4398-9268-f08101e0a9a4"),
                    ("trips.txt", "5bcae1a2-edd3-42d0-a1ce-559d78d2b639"),
                    ("stop_times.txt", "96acd81c-a29d-410f-b43e-fff4a21249b1"),
                )
            }},
        },
        "attribution": "Kocaeli Büyükşehir Belediyesi Açık Veri",
    },
}
# Official public holidays (full days). Religious ones follow the Diyanet calendar; add new years here.
HOLIDAYS = {date(year, month, day) for year in (2027, 2028) for month, day in ((1, 1), (4, 23), (5, 1), (5, 19), (7, 15), (8, 30), (10, 29))} | {
    date(2027, 3, 9), date(2027, 3, 10), date(2027, 3, 11), date(2027, 5, 16), date(2027, 5, 17), date(2027, 5, 18), date(2027, 5, 19)}
FEED_ERRORS = (OSError, ValueError, KeyError, IndexError, EOFError, zipfile.BadZipFile, zlib.error, csv.Error)
MAX_NETWORKS = 8  # 10-30 MB each
STALE_DAYS = 180
MAX_DAYS_AHEAD = 60
REFRESH_SECONDS = 7 * 86400
MAX_WALK_M = 700
WALK_MPS = 1.25
STEP_FREE_WALK_MPS = 1.0  # with a wheelchair, a pushchair or a walking aid
DAYTIME = 14 * 3600
NIGHT_ENDS = 4 * 3600  # meetings before 04:00 belong to the evening before
MAX_DIRECT_WALK_S = 40 * 60  # a longer walk is not a public-transport trip
ROUTE_FACTOR = 1.3  # straight line -> network distance, only for the carbon estimate


class Trip(NamedTuple):
    """One person's timetable trip: door-to-door seconds, when to leave (seconds of the day), vehicles boarded."""
    seconds: int
    depart: int
    rides: int = 1  # 0: walking the whole way is quicker


_lock = threading.Lock()
_networks: OrderedDict[tuple, transit_gtfs.TransitNetwork | None] = OrderedDict()
_last_days: dict[tuple[str, int], date | None] = {}
_damaged: dict[str, int] = {}  # feed file name -> modification time of the copy that could not be read
_facts: dict[tuple[str, date], dict] = {}  # what the last load found: feeds left out, dates used, wheelchair data


def data_dir() -> Path:
    configured = get_settings().transit_data_dir
    return Path(configured) if configured else _database_path().parent / "gtfs"


def city_files(city: str) -> list[Path]:
    folder = data_dir() / city
    return [folder / name for name in CITIES[city]["feeds"] if _valid_zip(folder / name)]


def _valid_zip(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return handle.read(2) == b"PK"
    except OSError:
        return False


def city_for(points: list[tuple[float, float]]) -> str | None:
    for key, city in CITIES.items():
        min_lat, min_lng, max_lat, max_lng = city["bbox"]
        if points and all(min_lat <= lat <= max_lat and min_lng <= lng <= max_lng for lat, lng in points):
            return key if city_files(key) else None
    return None


def network_for(city: str, day: date, accessible: bool = False) -> transit_gtfs.TransitNetwork | None:
    """The network that runs on ``day``. Days with the same services (ordinary Saturdays) share one.

    ``accessible`` leaves out vehicles and stops the timetable marks as not wheelchair accessible;
    where it marks none, both networks are the same and only one is kept.
    """
    with _lock:
        net = _load(city, day, False)
        return _load(city, day, True) if accessible and net is not None and net.wheelchair["blocked"] else net


def _load(city: str, day: date, accessible: bool) -> transit_gtfs.TransitNetwork | None:
    """Pick the usable feeds from their calendars first; the large tables are read only for a new pattern."""
    ask, services, used_dates, excluded = timetable_day(day), {}, {}, []
    for path in city_files(city):
        if path.name in _damaged and _damaged[path.name] == path.stat().st_mtime_ns:
            excluded.append(path.name)
            continue
        try:
            used, running, special = transit_gtfs.feed_service(path, day)
            if ask != day and not special:  # a public holiday the feed does not know about
                used, running, _ = transit_gtfs.feed_service(path, ask)
        except FEED_ERRORS as exc:
            _set_aside(path, exc)
            excluded.append(path.name)
            continue
        if (day - used).days > STALE_DAYS:
            excluded.append(path.name)
        else:
            services[path], used_dates[path.name] = running, used
    dates = {used for used in used_dates.values()}
    key = (city, accessible, tuple((path.name, path.stat().st_mtime_ns, running) for path, running in services.items()))
    if key in _networks:
        _networks.move_to_end(key)
    else:
        nets = None
        if services:
            # Feeds may need different dates (one has a holiday calendar, another not): ask each for the date it uses.
            try:
                nets = transit_gtfs.load_network(list(services), day, accessible=accessible, dates=used_dates)
            except FEED_ERRORS:
                for path in services:  # find the damaged file and go on without it
                    try:
                        transit_gtfs.load_network(path, used_dates[path.name])
                    except FEED_ERRORS as exc:
                        _set_aside(path, exc)
                return _load(city, day, accessible) if any(path.name in _damaged for path in services) else None
        _networks[key] = nets  # also remembers that nothing is available
        while len(_networks) > MAX_NETWORKS:
            _networks.popitem(last=False)
    net = _networks[key]
    _facts[(city, day)] = {"excluded": excluded, "dates": used_dates, "holiday": ask != day and dates != {day},
                           "wheelchair": net.wheelchair if net else {}}
    return net


def _set_aside(path: Path, exc: Exception) -> None:
    """A file that cannot be read is skipped until it is replaced; the other feeds of the city keep working."""
    log.warning("GTFS file skipped: %s (%s)", path.name, type(exc).__name__)
    _damaged[path.name] = path.stat().st_mtime_ns


def timetable_day(day: date) -> date:
    """On public holidays municipalities run the Sunday timetable: the Sunday before that day."""
    return day - timedelta(days=(day.weekday() + 1) % 7) if day in HOLIDAYS else day


def excluded_feeds(city: str, day: date) -> list[str]:
    return _facts.get((city, day), {}).get("excluded", [])


def riders(scenario: Scenario) -> list:
    return [user for user in scenario.users if (user.travel_mode or scenario.travel_mode) == "transit"]


def covers(scenario: Scenario) -> bool:
    """Are all transit riders inside a city whose timetable is installed?"""
    return city_for([(user.lat, user.lng) for user in riders(scenario)]) is not None


def attribution(scenario: Scenario) -> str:
    city = city_for([(user.lat, user.lng) for user in riders(scenario)])
    return CITIES[city]["attribution"] if city else "açık"


def timetable_notes(scenario: Scenario) -> list[str]:
    """What the user should know about the timetable behind these results."""
    city = city_for([(user.lat, user.lng) for user in riders(scenario)])
    if city is None or scenario.time_window is None:
        return []
    day = date.fromisoformat(scenario.time_window.date)
    if (city, day) not in _facts:  # e.g. the feeds were refreshed since the search
        network_for(city, day, scenario.accessible)
    facts = _facts.get((city, day), {})
    notes = []
    excluded = " ".join(facts.get("excluded", []))
    if city == "izmir":  # the ferry operator publishes no usable timetable
        notes.append(("İZBAN ve vapur" if "izban" in excluded else "Vapur") + " seferleri hesaba katılmadı; güncel açık verileri yok.")
    lost = [label for word, label in (("eshot", "ESHOT otobüsleri"), ("metro", "metro"), ("tram", "tramvay")) if word in excluded]
    if lost:
        notes.append(f"Sefer verisi okunamadığı için hesaba katılmayan hatlar: {', '.join(lost)}.")
    earlier = sorted({used for used in facts.get("dates", {}).values() if used != day})
    if facts.get("holiday"):
        notes.append("Seçtiğiniz gün resmî tatil; pazar tarifesi varsayıldı. Belediyenin duyurusunu kontrol edin.")
    elif earlier:
        notes.append(f"{day.day} {TURKISH_MONTHS[day.month - 1]} için tarife henüz yayımlanmadığından benzer bir günün "
                     f"({earlier[-1].day} {TURKISH_MONTHS[earlier[-1].month - 1]} {earlier[-1].year}) seferleri kullanıldı.")
    if scenario.accessible:
        wheelchair = facts.get("wheelchair", {})
        vehicles = "Tarifede araçlar tekerlekli sandalyeye uygun işaretli" if wheelchair.get("trips_ok") else "Tarifede araçların tekerlekli sandalyeye uygunluğu belirtilmemiş"
        stops = "durak bilgisi de var" if wheelchair.get("stops_ok") else "duraklar için bilgi yok"
        notes.append(f"{vehicles}, {stops}. Uygun değil işaretli sefer ve duraklar kullanılmadı; yola çıkmadan önce belediyeye sorun.")
    return notes


def now_in_turkey() -> datetime:
    return datetime.now(timezone(timedelta(hours=3))).replace(tzinfo=None)


def seconds_into(day: str) -> float:
    """Now, counted in seconds from 00:00 of the meeting day (negative while that day has not begun)."""
    return (now_in_turkey() - datetime.fromisoformat(day)).total_seconds()


def too_late(depart: float, now: float) -> bool:
    """The departure time people are shown (see ``clock``) has passed."""
    return depart // 300 * 300 < now


def upcoming(window: TimeWindow) -> TimeWindow:
    """The window without meeting times that have passed (or are minutes away)."""
    now = now_in_turkey()
    day = date.fromisoformat(window.date)
    if day < now.date():
        raise ValueError("Seçtiğiniz gün geçti. Bugün veya sonrası için bir gün seçin.")
    if (day - now.date()).days > MAX_DAYS_AHEAD:
        raise ValueError(f"En fazla {MAX_DAYS_AHEAD} gün sonrası için saat önerilebilir.")
    if day > now.date():
        return window
    earliest = now.hour * 60 + now.minute + 15
    left = [slot for slot in window.slots() if TimeWindow.minutes(slot) >= earliest]
    if not left:
        raise ValueError("Bu saat aralığı bugün için geçti. Daha geç bir saat veya başka bir gün seçin.")
    if left[0] == window.start:
        return window
    end = window.end if TimeWindow.minutes(window.end) > TimeWindow.minutes(left[0]) else f"{int(left[0][:2]):02d}:{min(59, int(left[0][3:]) + 1):02d}"
    return TimeWindow(date=window.date, start=left[0], end=end, step_minutes=window.step_minutes)


def google_times(scenario: Scenario, distance_m: float) -> dict[str, dict[str, str]]:
    """Per travel mode, the Google Routes parameters for a meeting in the middle of the window.

    Google answers for one moment per paid call, so the window is represented by its middle slot.
    """
    window = scenario.time_window
    if window is None:
        return {}
    arrive = datetime.fromisoformat(f"{window.date}T{middle_slot(window)}")
    times = {"transit": {"arrivalTime": f"{arrive.isoformat()}+03:00"}}
    leave = arrive - timedelta(seconds=synthetic_duration_seconds(distance_m, "driving"))
    if leave > now_in_turkey() + timedelta(minutes=2):  # Google refuses departures in the past
        times["driving"] = {"departureTime": f"{leave.replace(microsecond=0).isoformat()}+03:00"}
    return times


def middle_slot(window: TimeWindow) -> str:
    slots = window.slots()
    return slots[len(slots) // 2]


def slot_seconds(window: TimeWindow) -> list[int]:
    return [TimeWindow.minutes(slot) * 60 for slot in window.slots()]


def trips_key(scenario: Scenario) -> str:
    """What the trips depend on besides the venues: the window and every person's point and mode."""
    return repr((scenario.time_window, scenario.accessible, scenario.travel_mode, [(user.id, user.lat, user.lng, user.travel_mode) for user in scenario.users]))


def transit_trips(scenario: Scenario, candidates: list[PlaceCandidate]) -> dict[tuple[str, str], list[Trip | None]]:
    """Per (transit user, candidate) the trip that arrives by each possible meeting time.

    A pair with only ``None`` has service during the day but not in this window. Pairs the timetable
    does not cover at all are left out, so the caller can ask another source. Empty when the city is
    not covered. The result is kept with the in-memory session, so changing priorities does not
    repeat the search.
    """
    window = scenario.time_window
    users = riders(scenario)
    if window is None or not users or not candidates:
        return {}
    key, wanted = trips_key(scenario), {item.id for item in candidates}
    cached = session_store.get_trips(scenario.id, key)
    if cached and wanted <= cached[0]:
        return cached[1]
    city = city_for([(user.lat, user.lng) for user in users] + [(item.lat, item.lng) for item in candidates])
    result: dict[tuple[str, str], list[Trip | None]] = {}
    if city:
        arrivals = slot_seconds(window)
        for user in users:
            rows = _arrive_by(scenario, city, user, candidates, arrivals)
            if rows is None:
                continue
            silent = [item for index, item in enumerate(candidates) if not any(row[index] for row in rows)]
            served = {item.id for item, trip in zip(silent, (_arrive_by(scenario, city, user, silent, [DAYTIME]) or [[]])[0]) if trip} if silent else set()
            for index, item in enumerate(candidates):
                trips = [Trip(*row[index]) if row[index] else None for row in rows]
                if any(trips) or item.id in served:
                    result[(user.id, item.id)] = trips
    session_store.put_trips(scenario.id, key, wanted, result)
    return result


def _arrive_by(scenario: Scenario, city: str, user, candidates: list[PlaceCandidate], arrivals: list[int]) -> list[list[tuple[int, int, int] | None]] | None:
    day = date.fromisoformat(scenario.time_window.date)
    rows = _arrive_on(scenario, city, user, candidates, arrivals, day)
    # After midnight people still travel with the evening before: its timetable counts on past 24:00.
    small_hours = [index for index, at in enumerate(arrivals) if at < NIGHT_ENDS]
    if small_hours and (night := _arrive_on(scenario, city, user, candidates, [arrivals[index] + 86400 for index in small_hours], day - timedelta(days=1))):
        rows = rows or [[None] * len(candidates) for _ in arrivals]
        for index, evening in zip(small_hours, night):
            shifted = [(trip[0], trip[1] - 86400, trip[2]) if trip else None for trip in evening]
            rows[index] = [min(filter(None, pair), default=None) for pair in zip(rows[index], shifted)]
    return rows


def _arrive_on(scenario: Scenario, city: str, user, candidates: list[PlaceCandidate], arrivals: list[int], day: date) -> list[list[tuple[int, int, int] | None]] | None:
    net = network_for(city, day, scenario.accessible)
    origin = GeoPoint(user.lat, user.lng)
    if net is None or not transit_gtfs.covers(net, origin, MAX_WALK_M):
        return None
    return transit_gtfs.trips_arriving_by(
        net, origin, [GeoPoint(item.lat, item.lng) for item in candidates], arrivals, max_walk_m=MAX_WALK_M,
        walk_speed_mps=STEP_FREE_WALK_MPS if scenario.accessible else WALK_MPS, max_direct_walk_s=MAX_DIRECT_WALK_S)


def daytime_seconds(scenario: Scenario, user, candidate: PlaceCandidate) -> int | None:
    """The trip in the middle of the day, for a pair without service in the requested window."""
    city = city_for([(user.lat, user.lng), (candidate.lat, candidate.lng)])
    rows = _arrive_by(scenario, city, user, [candidate], [DAYTIME]) if city else None
    return rows[0][0][0] if rows and rows[0][0] else None


def clock(seconds: float) -> str:
    """``HH:MM`` of a time of day in seconds, rounded down to five minutes; wraps before midnight."""
    minutes = int(seconds // 300 * 5) % 1440
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


TURKISH_DAYS = ["Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"]
TURKISH_MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]


def meeting_label(day: str, slot: str) -> str:
    value = date.fromisoformat(day)
    return f"{TURKISH_DAYS[value.weekday()]} {value.day} {TURKISH_MONTHS[value.month - 1]}, {slot}"


def crowd_level(day: str, slot: str) -> str:
    """Typical public-transport load by hour. A general weekday/weekend pattern, not live data."""
    value = timetable_day(date.fromisoformat(day))
    minutes = TimeWindow.minutes(slot)
    if value.weekday() < 5 and (7 * 60 <= minutes <= 9 * 60 + 30 or 17 * 60 <= minutes <= 19 * 60 + 30):
        return "Yoğun"
    if value.weekday() >= 5 and 13 * 60 <= minutes <= 19 * 60:
        return "Orta"
    return "Sakin"


async def _download(client: httpx.AsyncClient, url: str, target: Path) -> None:
    """Stream to disk: Kocaeli's stop_times.txt alone is ~100 MB."""
    async with client.stream("GET", url) as response:
        response.raise_for_status()
        with target.open("wb") as handle:
            async for chunk in response.aiter_bytes(1 << 20):
                handle.write(chunk)


async def _ckan_latest_zip(client: httpx.AsyncClient, base: str, package: str) -> str:
    response = await client.get(f"{base}/api/3/action/package_show", params={"id": package})
    response.raise_for_status()
    resources = [item for item in response.json()["result"]["resources"]
                 if str(item.get("url", "")).lower().endswith(".zip") or str(item.get("format", "")).lower() == "zip"]
    if not resources:
        raise ValueError("no zip resource in the package")
    latest = max(resources, key=lambda item: item.get("last_modified") or item.get("created") or "")
    return latest["url"]


def _zip_tables(parts: Path, target: Path, names: list[str]) -> None:
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in names:
            archive.write(parts / name, name)


def _check_feed(path: Path) -> None:
    """A cut-off or empty download must not replace a working file."""
    if not transit_gtfs.load_network(path, datetime.now(timezone.utc).date()).n_trips:
        raise ValueError("no trips in the feed")


async def _fetch_feed(client: httpx.AsyncClient, source: str | dict, path: Path) -> None:
    temp = path.with_suffix(".part")
    try:
        if isinstance(source, dict) and "files" in source:
            parts = path.with_suffix(".parts")
            parts.mkdir(exist_ok=True)
            try:
                for name, url in source["files"].items():
                    await _download(client, url, parts / name)
                await asyncio.to_thread(_zip_tables, parts, temp, list(source["files"]))
            finally:
                for item in parts.glob("*"):
                    item.unlink()
                parts.rmdir()
        else:
            url = await _ckan_latest_zip(client, source["ckan"], source["package"]) if isinstance(source, dict) else source
            await _download(client, url, temp)
        if not _valid_zip(temp):
            raise ValueError("not a zip file")
        await asyncio.to_thread(_check_feed, temp)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


async def refresh_feeds(client: httpx.AsyncClient | None = None) -> None:
    """Download missing or week-old official feeds; keeps the previous file if a download fails."""
    settings = get_settings()
    if not settings.transit_downloads_enabled and client is None:
        return
    own = client is None
    client = client or httpx.AsyncClient(timeout=httpx.Timeout(60, read=300), follow_redirects=True,
                                         headers={"User-Agent": "ORTAYOL-GTFS/1.0 (+https://ortayol.web.tr/destek.html)"})
    replaced = False
    try:
        for city, spec in CITIES.items():
            folder = data_dir() / city
            folder.mkdir(parents=True, exist_ok=True)
            for name, source in spec["feeds"].items():
                path = folder / name
                if path.exists() and time.time() - path.stat().st_mtime < REFRESH_SECONDS:
                    continue
                try:
                    await _fetch_feed(client, source, path)
                    replaced = True
                    log.info("GTFS updated: %s/%s", city, name)
                except Exception as exc:  # network or publisher problem: keep the old copy
                    log.warning("GTFS download failed for %s/%s: %s", city, name, exc)
    finally:
        if own:
            await client.aclose()
    if replaced:  # in a thread: the lock may be held while a city's timetable loads
        await asyncio.to_thread(_forget_networks)


def _forget_networks() -> None:
    with _lock:
        _networks.clear()
        _facts.clear()
        _damaged.clear()


async def refresh_loop() -> None:
    while True:
        try:
            await refresh_feeds()
        except Exception as exc:
            log.warning("GTFS refresh failed: %s", exc)
        await asyncio.sleep(86400)


def valid_until() -> dict[str, str]:
    """Per city the last day its current timetables cover (the earliest among its usable feeds)."""
    result = {}
    today = datetime.now(timezone.utc).date()
    for city in CITIES:
        ends = []
        for path in city_files(city):
            stamp = (str(path), path.stat().st_mtime_ns)
            if stamp not in _last_days:
                try:
                    _last_days[stamp] = transit_gtfs.last_day(path)
                except FEED_ERRORS:
                    _last_days[stamp] = None
            last = _last_days[stamp]
            if last and (today - last).days <= STALE_DAYS:
                ends.append(last)
        if ends:
            result[city] = min(ends).isoformat()
    return result


def capability() -> dict:
    return {key: {"name": spec["name"], "available": bool(city_files(key)), "attribution": spec["attribution"]}
            for key, spec in CITIES.items()}
