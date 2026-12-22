"""Feed downloads: plain zips, CKAN-resolved zips and tables zipped on the server."""
import asyncio
import io
import zipfile
from datetime import date

import httpx

from app.services import transit_service


TABLES = {  # one bus between two stops, every day until 2099
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\na,A,38.40,27.10\nb,B,38.41,27.12\n",
    "routes.txt": "route_id,route_type\nr,3\n",
    "trips.txt": "route_id,service_id,trip_id\nr,s,t\n",
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,08:00:00,08:00:00,a,1\nt,08:10:00,08:10:00,b,2\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\ns,1,1,1,1,1,1,1,20200101,20991231\n",
}


def _zip_bytes(**changed) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, text in {**TABLES, **{f"{key}.txt": value for key, value in changed.items()}}.items():
            archive.writestr(name, text)
    return buffer.getvalue()


def _handler(seen):
    def handle(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        seen.append(url)
        if "package_show" in url:
            return httpx.Response(200, json={"result": {"resources": [
                {"url": "https://acikveri.konya.bel.tr/old/gtfs_10_2026.zip", "format": "ZIP", "last_modified": "2026-10-18T00:00:00"},
                {"url": "https://acikveri.konya.bel.tr/new/gtfs_11_2026.zip", "format": "ZIP", "last_modified": "2026-11-18T00:00:00"},
                {"url": "https://acikveri.konya.bel.tr/readme.pdf", "format": "PDF", "last_modified": "2026-12-01T00:00:00"},
            ]}})
        if "izban" in url:
            return httpx.Response(200, text="<html>bakımda</html>")
        if "veri.kocaeli.bel.tr" in url:
            return httpx.Response(200, text=TABLES.get(url.rsplit("/", 1)[-1], "x\n"))
        if "eshot" in url:
            return httpx.Response(503)
        if "gaziantep" in url:
            return httpx.Response(200, content=_zip_bytes(trips="route_id,service_id,trip_id\n"))  # no trips at all
        return httpx.Response(200, content=_zip_bytes())
    return handle


def test_refresh_downloads_every_city_format(tmp_path, monkeypatch):
    monkeypatch.setattr(transit_service, "data_dir", lambda: tmp_path)
    old_bus = tmp_path / "izmir" / "bus-eshot-gtfs.zip"
    old_bus.parent.mkdir(parents=True)
    old_bus.write_bytes(_zip_bytes())
    import os
    os.utime(old_bus, (0, 0))  # week-old copy: refreshed, but kept when the publisher fails
    seen = []

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler(seen))) as client:
            await transit_service.refresh_feeds(client)
    asyncio.run(run())

    assert old_bus.read_bytes()[:2] == b"PK"  # 503 kept the previous file
    assert not (tmp_path / "izmir" / "rail-izban-gtfs.zip").exists()  # HTML is never saved
    assert (tmp_path / "izmir" / "rail-metro-gtfs.zip").read_bytes()[:2] == b"PK"
    assert "https://acikveri.konya.bel.tr/new/gtfs_11_2026.zip" in seen  # latest CKAN release
    assert (tmp_path / "konya" / "konya-gtfs.zip").exists()
    assert not (tmp_path / "gaziantep" / "gaziantep-gtfs.zip").exists()  # an empty timetable is not accepted
    with zipfile.ZipFile(tmp_path / "kocaeli" / "kocaeli-gtfs.zip") as archive:
        assert sorted(archive.namelist()) == sorted(transit_service.CITIES["kocaeli"]["feeds"]["kocaeli-gtfs.zip"]["files"])
        assert archive.read("stop_times.txt").decode() == TABLES["stop_times.txt"]
    assert not list(tmp_path.rglob("*.part")) and not list(tmp_path.rglob("*.parts"))
    assert set(transit_service.capability()) == {"izmir", "konya", "gaziantep", "kocaeli"}


def test_fresh_files_are_not_downloaded_again(tmp_path, monkeypatch):
    monkeypatch.setattr(transit_service, "data_dir", lambda: tmp_path)
    for city, spec in transit_service.CITIES.items():
        (tmp_path / city).mkdir()
        for name in spec["feeds"]:
            (tmp_path / city / name).write_bytes(_zip_bytes())
    seen = []
    loaded = {("izmir", date(2027, 1, 9)): {"holiday": False}}
    monkeypatch.setattr(transit_service, "_facts", loaded)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler(seen))) as client:
            await transit_service.refresh_feeds(client)
    asyncio.run(run())
    assert seen == [] and loaded  # nothing new: what is loaded stays loaded


def test_a_damaged_file_leaves_the_other_feeds_of_the_city_working(tmp_path, monkeypatch):
    monkeypatch.setattr(transit_service, "data_dir", lambda: tmp_path)
    folder = tmp_path / "izmir"
    folder.mkdir()
    (folder / "rail-metro-gtfs.zip").write_bytes(_zip_bytes())
    (folder / "bus-eshot-gtfs.zip").write_bytes(_zip_bytes()[:300])  # cut off
    (folder / "rail-tramizmir-gtfs.zip").write_bytes(_zip_bytes(stop_times="trip_id\n"))  # readable calendar, no usable trips
    for cache in (transit_service._networks, transit_service._facts, transit_service._damaged):
        cache.clear()
    day = date(2027, 1, 9)
    net = transit_service.network_for("izmir", day)
    assert net is not None and net.n_trips == 1
    assert "bus-eshot-gtfs.zip" in transit_service.excluded_feeds("izmir", day)
    # Days with the same services share one network; replacing the file brings the feed back.
    assert transit_service.network_for("izmir", date(2027, 1, 16)) is net and len(transit_service._networks) == 1
    import os
    (folder / "bus-eshot-gtfs.zip").write_bytes(_zip_bytes())
    os.utime(folder / "bus-eshot-gtfs.zip", (1, 1))
    assert transit_service.network_for("izmir", day).n_trips == 2


def test_public_holidays_use_the_sunday_timetable(tmp_path, monkeypatch):
    monkeypatch.setattr(transit_service, "data_dir", lambda: tmp_path)
    (tmp_path / "konya").mkdir()
    calendar = TABLES["calendar.txt"].replace("s,1,1,1,1,1,1,1", "s,1,1,1,1,1,1,0") + "sun,0,0,0,0,0,0,1,20200101,20991231\n"
    path = tmp_path / "konya" / "konya-gtfs.zip"
    path.write_bytes(_zip_bytes(calendar=calendar, trips=TABLES["trips.txt"] + "r,sun,t2\nr,sun,t3\n",
                                stop_times=TABLES["stop_times.txt"] + "".join(f"t{k},1{k}:00:00,1{k}:00:00,a,1\nt{k},1{k}:10:00,1{k}:10:00,b,2\n" for k in (2, 3))))
    for cache in (transit_service._networks, transit_service._facts, transit_service._damaged):
        cache.clear()
    friday, new_year = date(2027, 1, 8), date(2027, 1, 1)
    assert transit_service.timetable_day(new_year) == date(2026, 12, 27) and transit_service.timetable_day(friday) == friday
    assert transit_service.network_for("konya", friday).n_trips == 1
    assert transit_service.network_for("konya", new_year).n_trips == 2 and transit_service._facts[("konya", new_year)]["holiday"]
    assert transit_service.crowd_level("2027-01-08", "08:30") == "Yoğun" and transit_service.crowd_level("2027-01-01", "08:30") == "Sakin"


def test_city_bounds_do_not_overlap():
    boxes = [spec["bbox"] for spec in transit_service.CITIES.values()]
    for i, a in enumerate(boxes):
        for b in boxes[i + 1:]:
            assert a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1]
    assert transit_service.city_for([(37.8746, 32.4932)]) is None or transit_service.city_for([(37.8746, 32.4932)]) == "konya"


REAL = {  # (center, nearby district) per city; runs only where the official feed was downloaded locally
    "konya": ((37.8726, 32.4924), (37.8800, 32.5200)),
    "gaziantep": ((37.0662, 37.3833), (37.0750, 37.4100)),
    "kocaeli": ((40.7654, 29.9408), (40.7660, 29.9200)),
}


import pytest  # noqa: E402
from pathlib import Path  # noqa: E402

from app.services import transit_gtfs  # noqa: E402

LOCAL = Path(__file__).resolve().parents[2] / "output" / "gtfs"


@pytest.mark.parametrize("city", sorted(REAL))
def test_real_city_timetable(city, monkeypatch):
    if not (LOCAL / city).exists():
        pytest.skip("official feed not downloaded")
    monkeypatch.setattr(transit_service, "data_dir", lambda: LOCAL)
    transit_service._networks.clear()
    origin, target = REAL[city]
    assert transit_service.city_for([origin, target]) == city
    net = transit_service.network_for(city, date(2027, 1, 9))
    assert net is not None and transit_service.excluded_feeds(city, date(2027, 1, 9)) == []
    rows = transit_gtfs.travel_times_by_departure(net, transit_gtfs.GeoPoint(*origin), [transit_gtfs.GeoPoint(*target)],
                                                  [15 * 3600, 16 * 3600], max_walk_m=transit_service.MAX_WALK_M)
    assert all(row[0] is not None and 5 * 60 < row[0] < 60 * 60 for row in rows)
    transit_service._networks.clear()
