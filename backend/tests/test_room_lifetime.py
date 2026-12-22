"""How long rooms, starting points and mobile sessions live."""
import pytest
from app.services import group_invites

from test_public_release import client, headers, production  # noqa: F401


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(group_invites, "monotonic", clock)
    group_invites.groups.clear()
    group_invites.hosts.clear()
    yield clock
    group_invites.groups.clear()
    group_invites.hosts.clear()


def test_points_expire_two_hours_after_they_were_added_and_the_room_stays_while_used(production, clock):  # noqa: F811
    place = {"lat": 39.92, "lng": 32.85}
    with client(production) as host:
        hh = headers(host)
        clock.now = 1000.0
        room = host.post("/groups", headers=hh, json={"room": True, "name": "Cuma"}).json()
        guest = lambda **body: host.post("/groups/guest", headers=hh, json=body).json()
        first = host.post("/groups/join", headers=hh, json={"join": room["join"], "name": "Mehmet"}).json()
        saved = guest(token=first["token"], action="locate", location=place)
        assert saved["place_expires_in"] == group_invites.MEETING_SECONDS
        clock.now += 6000
        host.get("/groups/mine")  # the host is still there: two more hours for the room
        second = host.post("/groups/join", headers=hh, json={"join": room["join"], "name": "Mehmet"}).json()
        guest(token=second["token"], action="locate", location=place)
        seats = host.get("/groups/mine").json()["seats"]
        assert len({seat["id"] for seat in seats}) == 2  # same name, still told apart
        points = host.post("/groups/locations", headers=hh).json()
        assert [point["id"] for point in points] == [seat["id"] for seat in seats]
        revision = host.get("/groups/mine").json()["revision"]
        clock.now += 1200  # 7200 s after the first point
        mine = host.get("/groups/mine").json()
        assert [seat["ready"] for seat in mine["seats"]] == [False, True] and mine["revision"] == revision + 1
        assert guest(token=first["token"], action="view")["place_expires_in"] is None
        clock.now += group_invites.MEETING_SECONDS  # nobody uses the room any more
        assert host.get("/groups/mine").json() is None
        assert host.post("/groups/join", headers=hh, json={"join": room["join"], "name": "Geç"}).status_code == 404


def test_an_unsaved_room_ends_within_a_day(production, clock):  # noqa: F811
    with client(production) as host:
        hh = headers(host)
        host.post("/groups", headers=hh, json={"room": True, "name": "Uzun"})
        for _ in range(30):
            clock.now += 3000
            alive = host.get("/groups/mine").json()
        assert alive is None


def test_mobile_session_is_renewed_for_the_same_session(production, clock):  # noqa: F811
    with client(production) as phone:
        token = phone.post("/mobile/session").json()["access_token"]
        bearer = {"Authorization": f"Bearer {token}"}
        phone.post("/groups", headers=bearer, json={"room": True, "name": "Oda"})
        renewed = phone.post("/mobile/session", headers=bearer)
        assert renewed.status_code == 200
        again = {"Authorization": f"Bearer {renewed.json()['access_token']}"}
        assert phone.get("/groups/mine", headers=again).json()["name"] == "Oda"
        assert phone.post("/mobile/session", headers={"Authorization": "Bearer broken"}).status_code == 401
