"""Votes, decisions and the copies of members' points in searches: every state can be left again, nothing outlives its promise."""
import pytest

from app.schemas import PlaceCandidate, RouteMetric
from app.services import group_invites, session_store

from test_public_release import client, headers, production  # noqa: F401
from test_room_lifetime import clock  # noqa: F401

POINTS = [{"lat": 39.92, "lng": 32.85}, {"lat": 39.93, "lng": 32.86}]


class Room:
    """A host and two members over HTTP; venues and routes are put in as the paid search would."""

    def __init__(self, app, clock, monkeypatch):  # noqa: F811
        monkeypatch.setattr(session_store, "_now", lambda: clock.now)
        self.host, self.guest = client(app), client(app)
        self.hh, self.gh = headers(self.host), headers(self.guest)
        self.link = self.post("", room=True, name="Cuma").json()["join"]
        self.tokens = [self.member("join", join=self.link, name=name).json()["token"] for name in ("Ayşe", "Can")]
        self.locate()

    def post(self, path, **body):
        return self.host.post(f"/groups{'/' if path else ''}{path}", headers=self.hh, json=body)

    def member(self, path, **body):
        return self.guest.post(f"/groups/{path}", headers=self.gh, json=body)

    def act(self, index, action="view", **body):
        return self.member("guest", token=self.tokens[index], action=action, **body)

    def locate(self):
        for index, point in enumerate(POINTS):
            assert self.act(index, "locate", location=point).status_code == 200

    def search(self, times=("15:00", "16:00", "17:00")):
        points = self.host.post("/groups/locations", headers=self.hh).json()
        found = self.host.post("/scenarios", headers=self.hh, json={"input_mode": "link", "session_only": True, "participant_locations": [
            {"label": p["label"], "value": f"{p['lat']},{p['lng']}"} for p in points]}).json()
        bundle = session_store._SESSION_SCENARIOS[found["id"]]
        bundle.candidates = [PlaceCandidate(id=k, scenario_id=found["id"], place_id=k, name=k, address="test", category="cafe",
                                            rating=4, review_count=2, lat=39, lng=32, provider="google") for k in ("p1", "p2", "p3")]
        bundle.routes = [RouteMetric(id=c.id + u["id"], scenario_id=found["id"], user_id=u["id"], candidate_id=c.id, duration_seconds=120,
                                     distance_meters=200, provider="google") for c in bundle.candidates for u in found["users"]]
        self.rank(found["id"], times)
        return found["id"]

    def rank(self, sid, times):
        """The results on the host's screen after comparing these hours; None: the venue no longer fits."""
        session_store._SESSION_SCENARIOS[sid].results = {
            f"p{i + 1}": {"address": "test", "meeting_time": f"Cumartesi 26 Aralık, {time}", "meeting_at": f"2026-12-26T{time}", "people": {}}
            for i, time in enumerate(times) if time}

    def ballot(self, sid, *venues):
        return self.post("ballot", scenario_id=sid, candidates=list(venues or ("p1", "p2")))


@pytest.fixture
def room(production, clock, monkeypatch):  # noqa: F811
    return Room(production, clock, monkeypatch)


def test_a_new_search_ends_an_undecided_vote_also_when_the_page_forgot_the_old_one(room):
    assert room.ballot(room.search()).status_code == 200
    assert room.act(0, "vote", candidate_id="p1").status_code == 200
    assert room.act(0, "locate", location=POINTS[0]).status_code == 409
    second = room.search()  # after a reload: the old search was never deleted
    assert room.act(0).json()["choices"] == [] and room.act(0).json()["vote"] is None
    assert room.act(0, "locate", location=POINTS[0]).status_code == 200
    assert room.ballot(second).status_code == 200
    # An announced decision stays until the host replaces it.
    assert room.post("decide", candidate_id="p2").json()["decision"] == "p2"
    third = room.search()
    assert room.act(1).json()["decision"] == "p2"
    assert room.post("decide", candidate_id="p3", scenario_id=third).json()["decision"] == "p3"


def test_the_host_can_always_end_a_vote(room, clock):  # noqa: F811
    room.ballot(room.search())
    ended = room.post("decide", candidate_id=None).json()
    assert ended["choices"] == [] and room.member("join", join=room.link, name="Ece").status_code == 200
    # The vote outlives the search and the points; afterwards it can still be decided or ended.
    room.ballot(room.search())
    clock.now += 3600
    room.host.get("/groups/mine")
    clock.now += 3700
    assert [seat["ready"] for seat in room.host.get("/groups/mine").json()["seats"]] == [False, False, False]
    assert not session_store._SESSION_SCENARIOS and len(room.act(0).json()["choices"]) == 2
    assert room.act(1, "locate", location=POINTS[1]).status_code == 409
    assert room.post("decide", candidate_id="p1").json()["decision"] == "p1"
    assert room.post("decide", candidate_id=None).json()["choices"] == []  # nothing left to vote on
    room.locate()
    assert room.ballot(room.search()).status_code == 200


def test_announcing_after_comparing_other_hours_tells_the_new_time(room):
    sid = room.search()
    time = lambda: next(c["meeting_time"][-5:] for c in room.act(0).json()["choices"] if c["id"] == room.act(0).json()["decision"])
    room.post("decide", candidate_id="p1", scenario_id=sid)
    assert time() == "15:00"
    room.rank(sid, ("18:00", "16:00", "17:00"))
    assert room.post("decide", candidate_id="p1", scenario_id=sid).status_code == 200 and time() == "18:00"
    room.post("decide", candidate_id=None)
    room.ballot(sid)
    room.act(0, "vote", candidate_id="p2")
    assert room.post("decide", candidate_id="p3", scenario_id=sid).status_code == 409  # the group is voting on others
    room.post("decide", candidate_id="p2")
    assert [c["votes"] for c in room.act(0).json()["choices"]] == [0, 1]  # announced as voted: the votes stay visible
    room.rank(sid, ("18:00", "19:00", "20:00"))
    assert room.post("decide", candidate_id="p3", scenario_id=sid).status_code == 200 and time() == "20:00"
    # A refusal leaves the earlier announcement alone.
    room.act(1, "withdraw")
    room.rank(sid, ("18:00", "19:00", "21:00"))
    assert room.post("decide", candidate_id="p3", scenario_id=sid).status_code == 409 and time() == "20:00"


def test_a_vote_is_not_refreshed_with_a_place_that_no_longer_fits(room):
    sid = room.search()
    room.ballot(sid)
    room.rank(sid, ("18:00", None, "19:00"))
    refused = room.ballot(sid)
    assert refused.status_code == 409 and "güncel sonuçlarda yok" in refused.json()["detail"]
    assert [c["meeting_time"][-5:] for c in room.act(0).json()["choices"]] == ["15:00", "16:00"]
    room.post("decide", candidate_id=None)
    assert room.ballot(sid, "p1", "p3").status_code == 200


def test_a_search_keeps_members_points_no_longer_than_promised(room, clock):  # noqa: F811
    clock.now += 6900
    sid = room.search()
    assert room.host.get(f"/scenarios/{sid}").status_code == 200
    clock.now += group_invites.MEETING_SECONDS - 6900 - 1
    assert room.host.get(f"/scenarios/{sid}").status_code == 200
    clock.now += 1  # as long after the points were added as the members' page says
    gone = room.host.get(f"/scenarios/{sid}")
    assert gone.status_code == 404 and gone.json()["detail"].startswith("Bu arama artık sunucuda yok")
    # Closing the room takes the copy along at once; a search without members' points is left alone.
    room.locate()
    sid = room.search()
    own = room.host.post("/scenarios", headers=room.hh, json={"input_mode": "link", "session_only": True, "participant_locations": [
        {"label": "A", "value": "38.4,27.1"}, {"label": "B", "value": "38.5,27.2"}]}).json()["id"]
    assert room.host.delete("/groups/mine", headers=room.hh).status_code == 204
    assert [room.host.get(f"/scenarios/{i}").status_code for i in (sid, own)] == [404, 200]


def test_after_a_decision_nobody_is_told_that_a_vote_is_running(room):
    room.post("decide", candidate_id="p1", scenario_id=room.search())
    late = room.member("join", join=room.link, name="Ece").json()["token"]
    refused = room.member("guest", token=late, action="locate", location=POINTS[0])
    assert refused.status_code == 409 and refused.json()["detail"].startswith("Karar açıklandı")
