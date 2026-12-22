"""Group invitations and rooms ("oda"). Guest capabilities travel in POST bodies, never paths.

Two kinds exist:

* A fixed-size invite has one private link per seat.
* A room has one shareable join link. Whoever opens it takes a seat, writes a name and adds
  a starting point; a private seat token on their device lets them change it later. The host
  can also add a person by name (someone without the link) and enters that person's point.

A room can be saved for a group of friends who meet often. A saved room keeps only its name,
the join link and each member's name and preferred travel mode; starting points, votes and
results stay in memory. A starting point is deleted two hours after it was added, whatever happens to
the room; the room itself stays open while the host uses it. A member's need for step-free access is
kept in memory only and shown to the host without a name. Saved rooms unused for SAVED_ROOM_DAYS are
deleted. Every token is stored as a SHA-256 hash.
"""
from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass, field
from secrets import token_urlsafe
from time import monotonic
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from ..config import get_settings
from ..db import get_conn
from ..schemas import TRAVEL_MODES, Coordinate
from . import session_store
from .request_context import current_session

router = APIRouter(prefix="/groups")
MEETING_SECONDS = 7140
ROOM_SECONDS = 86400  # an unsaved room never stays longer than a day, even in constant use
SAVED_ROOM_DAYS = 90
PANEL_DAYS = 30
MAX_LIVE_GROUPS = 300


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Seat:
    key: str  # hash of the seat token
    token: str | None = None  # plain token, fixed-size invites only (the host shares it)
    location: Coordinate | None = None
    placed: float = 0.0  # when the point was added; it lives MEETING_SECONDS from then
    vote: str | None = None
    name: str = ""
    travel_mode: str | None = None
    managed: bool = False  # added by the host; no device holds a token, the host sets the point
    step_free: bool = False  # needs step-free access; memory only, the host learns just "someone in the group"
    changed: int = 0  # when the member last changed how they travel or asked for step-free access

    def set_needs(self, travel_mode: str | None, step_free: bool) -> None:
        if travel_mode != self.travel_mode or step_free > self.step_free:
            self.changed = next(session_store.moments)
        self.travel_mode, self.step_free = travel_mode, step_free

    @classmethod
    def new(cls, **values):
        token = token_urlsafe(32)
        return cls(key=digest(token), **values), token


@dataclass
class Group:
    id: str
    seats: list[Seat]
    expires: float
    choices: dict = field(default_factory=dict)
    scenario: str = ""
    trips: dict = field(default_factory=dict)  # choice id -> seat key -> that person's own trip
    revision: int = 0  # grows whenever a starting point or the member list changes
    decision: str | None = None  # the choice the host announced; ends the vote
    room: bool = False
    name: str = ""
    join_key: str | None = None  # hash of the join token
    join: str | None = None  # plain join token while known in this process
    saved: bool = False
    opened: float = field(default_factory=lambda: monotonic())

    def keep_open(self) -> None:
        """Somebody uses the room: two more hours, for an unsaved room within its first day."""
        if self.room:
            end = monotonic() + MEETING_SECONDS
            self.expires = max(self.expires, end if self.saved else min(end, self.opened + ROOM_SECONDS))

    def put(self, seat: Seat, location: Coordinate | None) -> None:
        seat.location, seat.placed = location, monotonic()
        self.revision += 1
        self.keep_open()

    def counted(self):
        """Seats in a search: every seat of an invite, only seats with a point in a room."""
        return [s for s in self.seats if s.location] if self.room else self.seats


groups: dict[str, Group] = {}
hosts: dict[str, str] = {}  # host session id -> group id


def end(group: Group) -> None:
    """The meeting is over: its points go, and the copies of them in searches."""
    groups.pop(group.id, None)
    session_store.forget_room(group.id)


def cleanup():
    now = monotonic()
    for group in [g for g in groups.values() if g.expires <= now]:
        end(group)
    for group in groups.values():
        if group.room and group.scenario and not session_store.exists(group.scenario):
            group.scenario = ""  # the vote and the decision go on without the search
        for seat in group.seats:
            if group.room and seat.location and seat.placed + MEETING_SECONDS <= now:
                seat.location, seat.step_free = None, False
                group.revision += 1
    for session in [s for s, g in hosts.items() if g not in groups]:
        del hosts[session]


def purge_saved_rooms() -> None:
    cutoff = int(time.time()) - SAVED_ROOM_DAYS * 86400
    with get_conn() as conn:
        old = [row["id"] for row in conn.execute("SELECT id FROM saved_rooms WHERE updated_at < ?", (cutoff,))]
        for room_id in old:
            conn.execute("DELETE FROM saved_room_members WHERE room_id = ?", (room_id,))
            conn.execute("DELETE FROM saved_rooms WHERE id = ?", (room_id,))


def owner(request):
    if "id" not in request.session:
        request.session["id"] = token_urlsafe(24)
    return request.session["id"]


def hosted(request) -> Group | None:
    cleanup()
    group = groups.get(hosts.get(owner(request), ""))
    if group:
        group.keep_open()
    return group


def require_group(request) -> Group:
    group = hosted(request)
    if not group:
        raise HTTPException(404, "Davet sona erdi veya bu oturuma ait değil.")
    return group


def require_room(request) -> Group:
    group = require_group(request)
    if not group.room:
        raise HTTPException(409, "Bu işlem yalnızca odalar için kullanılabilir.")
    return group


def ballot(group):
    return [dict(choice, votes=sum(s.vote == key for s in group.seats)) for key, choice in group.choices.items()]


def summary(group):
    base = {"choices": ballot(group), "decision": group.decision, "expires_in": max(0, int(group.expires - monotonic()))}
    if not group.room:
        return {**base, "seats": [{"token": s.token, "ready": s.location is not None} for s in group.seats]}
    return {**base, "room": True, "name": group.name, "saved": group.saved, "join": group.join,
            "capacity": get_settings().public_max_participants,
            "revision": group.revision, "step_free": any(s.step_free for s in group.counted()),
            "seats": [{"id": s.key[:8], "name": s.name, "ready": s.location is not None, "travel_mode": s.travel_mode, "managed": s.managed}
                      for s in group.seats]}


def clean_name(value: str | None, limit: int = 40) -> str:
    return " ".join((value or "").split())[:limit]


def check_mode(value: str | None) -> str | None:
    if value in (None, ""):
        return None
    if value not in TRAVEL_MODES:
        raise ValueError("Desteklenmeyen ulaşım biçimi.")
    return value


def touch(room_id: str) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE saved_rooms SET updated_at = ? WHERE id = ?", (int(time.time()), room_id))


def panel_turn() -> bool:
    """A saved room adds to the anonymous city panel at most once in 30 days, however often it meets."""
    group = groups.get(hosts.get(current_session.get() or "", ""))
    if group is None or not group.saved:
        return True
    now = int(time.time())
    with get_conn() as conn:
        return conn.execute("UPDATE saved_rooms SET counted_at = ? WHERE id = ? AND counted_at < ?",
                            (now, group.id, now - PANEL_DAYS * 86400)).rowcount == 1


def store_members(group: Group) -> None:
    if not group.saved:
        return
    with get_conn() as conn:
        conn.execute("DELETE FROM saved_room_members WHERE room_id = ?", (group.id,))
        conn.executemany(
            "INSERT INTO saved_room_members (key_hash, room_id, position, name, travel_mode, managed) VALUES (?, ?, ?, ?, ?, ?)",
            [(s.key, group.id, i, s.name, s.travel_mode, int(s.managed)) for i, s in enumerate(group.seats)],
        )
        conn.execute("UPDATE saved_rooms SET name = ?, updated_at = ? WHERE id = ?", (group.name, int(time.time()), group.id))


def load_saved(where: str, value: str) -> Group | None:
    """A saved room, live in memory or loaded from the database (without any starting point)."""
    with get_conn() as conn:
        if where == "member":
            row = conn.execute("SELECT r.* FROM saved_rooms r JOIN saved_room_members m ON m.room_id = r.id WHERE m.key_hash = ?", (value,)).fetchone()
        else:
            row = conn.execute(f"SELECT * FROM saved_rooms WHERE {where}_hash = ?", (value,)).fetchone()
        if row is None:
            return None
        if row["id"] in groups:
            return groups[row["id"]]
        if len(groups) >= MAX_LIVE_GROUPS:
            raise HTTPException(429, "Grup kapasitesi aşıldı.")
        members = conn.execute("SELECT * FROM saved_room_members WHERE room_id = ? ORDER BY position", (row["id"],)).fetchall()
        conn.execute("UPDATE saved_rooms SET updated_at = ? WHERE id = ?", (int(time.time()), row["id"]))
    group = Group(id=row["id"], seats=[Seat(key=m["key_hash"], name=m["name"], travel_mode=m["travel_mode"], managed=bool(m["managed"])) for m in members],
                  expires=monotonic() + MEETING_SECONDS, room=True, name=row["name"], join_key=row["join_hash"], saved=True)
    groups[group.id] = group
    return group


def find_room_by_join(join: str) -> Group | None:
    key = digest(join)
    for group in groups.values():
        if group.room and group.join_key == key:
            return group
    return load_saved("join", key)


def find_seat(token: str) -> tuple[Group, Seat] | None:
    key = digest(token)
    for group in groups.values():
        for seat in group.seats:
            if seat.key == key:
                return group, seat
    group = load_saved("member", key)
    if group:
        return next(((group, s) for s in group.seats if s.key == key), None)
    return None


class NewGroup(BaseModel):
    size: int | None = Field(default=None, ge=2, le=12)
    room: bool = False
    name: str | None = Field(default=None, max_length=40)


@router.post("")
async def create(request: Request, body: NewGroup):
    cleanup()
    session = owner(request)
    if session in hosts:
        raise HTTPException(409, "Önce mevcut daveti kapatın.")
    if not body.room and body.size is None:
        raise HTTPException(422, "Kişi sayısı veya oda seçimi gerekli.")
    if (body.size or 0) > get_settings().public_max_participants or len(groups) >= 100:
        raise HTTPException(429, "Grup kapasitesi aşıldı.")
    group_id = token_urlsafe(12)
    if body.room:
        join = token_urlsafe(32)
        group = Group(id=group_id, seats=[], expires=monotonic() + MEETING_SECONDS, room=True,
                      name=clean_name(body.name) or "Oda", join_key=digest(join), join=join)
    else:
        seats = []
        for _ in range(body.size):
            seat, token = Seat.new()
            seat.token = token
            seats.append(seat)
        group = Group(id=group_id, seats=seats, expires=monotonic() + MEETING_SECONDS)
    groups[group_id] = group
    hosts[session] = group_id
    return summary(group)


@router.get("/mine")
async def mine(request: Request):
    group = hosted(request)
    return summary(group) if group else None


@router.delete("/mine", status_code=204)
async def close(request: Request):
    """End the current meeting. A saved room stays saved; its points and votes are cleared."""
    group = groups.get(hosts.pop(owner(request), ""))
    if group:
        end(group)
        if group.saved:
            touch(group.id)


class RoomName(BaseModel):
    name: str = Field(min_length=1, max_length=40)


@router.post("/save")
async def save(request: Request, body: RoomName):
    """Keep the room for later meetings. Returns the owner key once; the device stores it."""
    group = require_room(request)
    name = clean_name(body.name)
    if not name:
        raise HTTPException(422, "Oda adını yazın.")
    if group.saved:
        raise HTTPException(409, "Oda zaten kayıtlı.")
    key = token_urlsafe(32)
    group.name, group.saved = name, True
    with get_conn() as conn:
        conn.execute("INSERT INTO saved_rooms (id, owner_hash, join_hash, name, updated_at) VALUES (?, ?, ?, ?, ?)",
                     (group.id, digest(key), group.join_key, name, int(time.time())))
    store_members(group)
    return {**summary(group), "owner_key": key}


@router.post("/rename")
async def rename(request: Request, body: RoomName):
    group = require_room(request)
    name = clean_name(body.name)
    if not name:
        raise HTTPException(422, "Oda adını yazın.")
    group.name = name
    store_members(group)
    return summary(group)


class OwnerKey(BaseModel):
    key: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/open")
async def open_saved(request: Request, body: OwnerKey):
    cleanup()
    group = load_saved("owner", digest(body.key))
    if not group:
        raise HTTPException(404, "Kayıtlı oda bulunamadı; 90 gün kullanılmayan odalar silinir.")
    session = owner(request)
    previous = groups.get(hosts.get(session, ""))
    if previous and previous.id != group.id and not previous.saved:
        end(previous)
    hosts[session] = group.id
    group.keep_open()
    return summary(group)


@router.post("/forget", status_code=204)
async def forget(request: Request, body: OwnerKey):
    """Delete a saved room and its member names for good."""
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM saved_rooms WHERE owner_hash = ?", (digest(body.key),)).fetchone()
        if row is None:
            raise HTTPException(404, "Kayıtlı oda bulunamadı.")
        conn.execute("DELETE FROM saved_room_members WHERE room_id = ?", (row["id"],))
        conn.execute("DELETE FROM saved_rooms WHERE id = ?", (row["id"],))
    if row["id"] in groups:
        end(groups[row["id"]])
    cleanup()


class SeatIndex(BaseModel):
    seat: int = Field(ge=1, le=12)
    id: str | None = Field(default=None, max_length=16)  # the list on the host's screen may be older than the room


def chosen_seat(group: Group, body: SeatIndex) -> Seat:
    """The person the host pressed on; the position alone would hit a neighbour when somebody has just left."""
    if body.id:
        seat = next((s for s in group.seats if s.key[:8] == body.id), None)
    else:
        seat = group.seats[body.seat - 1] if body.seat <= len(group.seats) else None
    if seat is None:
        raise HTTPException(404, "Bu kişi odada yok.")
    return seat


@router.post("/remove")
async def remove(request: Request, body: SeatIndex):
    """The host removes a member, for example someone who received a forwarded link."""
    group = require_room(request)
    seat = chosen_seat(group, body)
    if group.choices and not group.decision:
        raise HTTPException(409, "Oylama sırasında kişi çıkarılamaz.")
    forget_trip(group, seat)
    group.seats = [s for s in group.seats if s is not seat]
    group.revision += 1
    store_members(group)
    return summary(group)


class NewMember(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    travel_mode: str | None = None

    @field_validator("travel_mode")
    @classmethod
    def valid_mode(cls, value: str | None) -> str | None:
        return check_mode(value)


def refuse_during_vote(group: Group) -> None:
    if group.decision:
        raise HTTPException(409, "Karar açıklandı; başlangıç noktası şu anda değiştirilemez. Yeniden planlamak için oda sahibi kararı geri almalı.")
    if group.choices:
        raise HTTPException(409, "Oylama sırasında başlangıç noktası değiştirilemez.")


def open_seat_slot(group: Group) -> None:
    if group.choices and not group.decision:  # after a decision latecomers may still join to see it
        raise HTTPException(409, "Oylama başladı; odaya yeni kişi eklenemez.")
    if len(group.seats) >= get_settings().public_max_participants:
        raise HTTPException(409, "Oda dolu.")


@router.post("/add")
async def add_member(request: Request, body: NewMember):
    """The host adds a person who will not open the link. A saved room keeps the name, never the point."""
    group = require_room(request)
    name = clean_name(body.name)
    if not name:
        raise HTTPException(422, "Kişinin adını yazın.")
    open_seat_slot(group)
    seat, _ = Seat.new(name=name, travel_mode=body.travel_mode, managed=True)  # the token is discarded
    group.seats.append(seat)
    store_members(group)
    return summary(group)


class MemberPlace(SeatIndex):
    location: Coordinate | None = None  # None clears the point
    travel_mode: str | None = None

    @field_validator("travel_mode")
    @classmethod
    def valid_mode(cls, value: str | None) -> str | None:
        return check_mode(value)


@router.post("/place")
async def place_member(request: Request, body: MemberPlace):
    """The host sets or clears the starting point of a person they added. Members set their own."""
    group = require_room(request)
    seat = chosen_seat(group, body)
    if not seat.managed:
        raise HTTPException(403, "Bu kişi konumunu kendisi ekler.")
    refuse_during_vote(group)
    group.put(seat, body.location)
    seat.set_needs(body.travel_mode, seat.step_free)
    store_members(group)
    return summary(group)


@router.post("/locations")
async def locations(request: Request):
    group = require_group(request)
    if not group.room:
        if not all(s.location for s in group.seats):
            raise HTTPException(409, "Tüm katılımcılar başlangıç noktalarını eklemeli.")
        return [s.location for s in group.seats]
    seats = group.counted()
    if len(seats) < 2:
        raise HTTPException(409, "Odada konumunu ekleyen en az iki kişi olmalı.")
    return [{"id": s.key[:8], "lat": s.location.lat, "lng": s.location.lng, "label": s.name or f"Kişi {i + 1}", "travel_mode": s.travel_mode}
            for i, s in enumerate(seats)]


class OpenBallot(BaseModel):
    scenario_id: str = Field(min_length=1, max_length=100)
    candidates: list[str] = Field(min_length=2, max_length=3)


@router.post("/ballot")
async def open_ballot(request: Request, body: OpenBallot):
    group = require_group(request)
    if group.decision:
        raise HTTPException(409, "Karar açıklandı. Yeniden oylamak için önce kararı geri alın.")
    set_choices(group, body, replaces=group.scenario != body.scenario_id)  # another search starts a new vote
    return summary(group)


class Decision(BaseModel):
    candidate_id: str | None = Field(default=None, max_length=100)  # None takes the announcement back
    scenario_id: str | None = Field(default=None, max_length=100)  # to announce a result without a vote


@router.post("/decide")
async def decide(request: Request, body: Decision):
    """The host announces where and when the group meets; every member sees it on their own page."""
    group = require_group(request)
    if body.candidate_id is None:
        announced, group.decision = group.decision, None
        # Without a decision this ends the vote. One place, or a search that is gone, leaves nothing to vote on.
        if not announced or len(group.choices) == 1 or not group.scenario:
            reset_ballot(group)
        return summary(group)
    chosen = group.choices.get(body.candidate_id)
    if body.scenario_id and session_store.get_scenario(body.scenario_id):
        # The host announces what is on the screen: another search, or the same one compared for other hours.
        shown = session_store.get_results(body.scenario_id).get(body.candidate_id)
        other = group.scenario != body.scenario_id
        if other or chosen and shown and shown["meeting_at"] != chosen["meeting_at"] or not chosen and (group.decision or not group.choices):
            set_choices(group, OpenBallot.model_construct(scenario_id=body.scenario_id, candidates=[body.candidate_id]), replaces=True)
            chosen = group.choices[body.candidate_id]
    if not chosen:
        raise HTTPException(409, "Oylamadaki seçeneklerden birini seçin." if group.choices else GONE)
    group.decision = body.candidate_id
    return summary(group)


GONE = "Bu sonuçlar gruptaki güncel başlangıç noktalarına veya ulaşım seçimlerine ait değil. Yeniden arayın."


def set_choices(group: Group, body: OpenBallot, replaces: bool = False) -> None:
    """Changes nothing when it refuses."""
    scenario = session_store.get_scenario(body.scenario_id)
    seats = group.counted()
    if not scenario or len(scenario.users) != len(seats) or not all(
        s.location and abs(s.location.lat - u.lat) < 0.000001 and abs(s.location.lng - u.lng) < 0.000001
        and session_store.made_after(scenario.id, s.changed)  # the host may still choose another mode in the form
        for s, u in zip(seats, scenario.users)
    ):
        raise HTTPException(409, GONE)
    known = {p.id: p for p in session_store.list_candidates(scenario.id) or []}
    routes = {(r.candidate_id, r.user_id) for r in session_store.list_routes(scenario.id) or []}
    if len(set(body.candidates)) != len(body.candidates) or any(
        i not in known or any((i, u.id) not in routes for u in scenario.users) for i in body.candidates
    ):
        raise HTTPException(422, "Tam rotası olan farklı sonuçlar seçin.")
    if group.choices and not replaces and (group.scenario != scenario.id or list(group.choices) != body.candidates):
        raise HTTPException(409, "Başlamış oylamanın seçenekleri değiştirilemez. Önce oylamayı iptal edin.")
    results = session_store.get_results(scenario.id)
    if results and any(i not in results for i in body.candidates):  # compared for other hours since
        raise HTTPException(409, "Seçeneklerden biri güncel sonuçlarda yok. Oylamayı iptal edip güncel sonuçlarla yeniden açın.")
    if replaces:
        reset_ballot(group)
    group.scenario = scenario.id
    group.choices = {i: {"id": i, "name": known[i].name, "provider": known[i].provider, "attributions": known[i].attributions,
                         **{key: results.get(i, {}).get(key) for key in ("address", "meeting_time", "meeting_at", "directions_url", "opening_hours", "accessible_verified")}}
                     for i in body.candidates}
    group.trips = {i: {seat.key: results.get(i, {}).get("people", {}).get(user.id) for seat, user in zip(seats, scenario.users)}
                   for i in body.candidates}


def searched(scenario) -> None:
    """The host started a search with members' points: it lives as long as they do, and ends an undecided vote."""
    group = groups.get(hosts.get(current_session.get() or "", ""))
    if not group or not group.room:
        return
    used = {(round(u.lat, 6), round(u.lng, 6)) for u in scenario.users}
    placed = [s.placed for s in group.seats if s.location and (round(s.location.lat, 6), round(s.location.lng, 6)) in used]
    if placed:
        session_store.tie_to_room(scenario.id, group.id, min(placed) + MEETING_SECONDS - monotonic())
        if group.choices and not group.decision:
            reset_ballot(group)


def forget_scenario(scenario_id):
    """The host deleted or replaced the search: its results and votes go, the room and its people stay,
    and so does an announced decision.

    Members' starting points belong to the members: they expire with the meeting, and each member can
    withdraw their own. The host ends the whole meeting with DELETE /groups/mine.
    """
    for key, group in list(groups.items()):
        if group.scenario == scenario_id:
            if group.decision:  # announced: people plan with it until the host takes it back or closes the group
                group.scenario = ""
            elif group.room:
                reset_ballot(group)
            else:  # a fixed-size invite belongs to one search
                del groups[key]


TOKEN = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")


def view(group, seat):
    index = group.seats.index(seat)
    # Each member sees only their own trip, never how long the others travel.
    choices = [{**choice, "my_trip": group.trips.get(choice["id"], {}).get(seat.key)} for choice in ballot(group)]
    return {"seat": index + 1, "ready": seat.location is not None, "choices": choices, "vote": seat.vote,
            "decision": group.decision,
            **({"room": True, "step_free": seat.step_free, "room_name": group.name, "name": seat.name, "travel_mode": seat.travel_mode,
                "place_expires_in": max(0, int(min(seat.placed + MEETING_SECONDS, group.expires) - monotonic())) if seat.location else None}
               if group.room else {})}


class JoinRoom(BaseModel):
    join: str = TOKEN
    name: str = Field(min_length=1, max_length=40)


@router.post("/join")
async def join(body: JoinRoom):
    """Take a new seat in a room. The returned seat token is the guest's only key to it."""
    cleanup()
    name = clean_name(body.name)
    if not name:
        raise HTTPException(422, "Adınızı yazın.")
    group = find_room_by_join(body.join)
    if not group:
        raise HTTPException(404, "Oda bağlantısı geçersiz veya oda silinmiş.")
    open_seat_slot(group)
    seat, token = Seat.new(name=name)
    group.seats.append(seat)
    store_members(group)
    return {"token": token, **view(group, seat)}


class GuestAction(BaseModel):
    token: str = TOKEN
    action: Literal["view", "locate", "vote", "withdraw", "leave"] = "view"
    location: Coordinate | None = None
    # Optional: consent is recorded by the first-launch notice.
    consent: Literal[True] | None = None
    candidate_id: str | None = Field(default=None, max_length=100)
    name: str | None = Field(default=None, max_length=40)
    travel_mode: str | None = None
    step_free: bool | None = None  # None keeps the current answer

    @field_validator("travel_mode")
    @classmethod
    def valid_mode(cls, value: str | None) -> str | None:
        return check_mode(value)


def forget_trip(group, seat):
    for trips in group.trips.values():
        trips.pop(seat.key, None)


def reset_ballot(group):
    group.decision = None
    group.choices.clear()
    group.trips.clear()
    group.scenario = ""
    for other in group.seats:
        other.vote = None


@router.post("/guest")
async def guest(body: GuestAction):
    cleanup()
    found = find_seat(body.token)
    if not found:
        raise HTTPException(404, "Davet bağlantısı geçersiz veya süresi dolmuş.")
    group, seat = found
    if body.action == "locate":
        refuse_during_vote(group)
        if not body.location:
            raise HTTPException(422, "Başlangıç noktası gerekli.")
        group.put(seat, body.location)
        seat.set_needs(body.travel_mode if group.room else seat.travel_mode, seat.step_free if body.step_free is None else body.step_free)
        if group.room:
            seat.name = clean_name(body.name) or seat.name
            store_members(group)
    elif body.action == "vote":
        took_part = seat.location or any(seat.key in trips for trips in group.trips.values())  # the point may have expired since
        if not took_part or body.candidate_id not in group.choices:
            raise HTTPException(409, "Bu oylama seçeneği kullanılamıyor.")
        if group.decision:
            raise HTTPException(409, "Karar açıklandı; oylama kapandı.")
        seat.vote = body.candidate_id
    elif body.action == "withdraw":
        if seat.location and group.choices and not group.decision:
            reset_ballot(group)
        forget_trip(group, seat)
        seat.location = None
        group.revision += 1
        seat.vote = None
        seat.step_free = False
    elif body.action == "leave":
        if not group.room:
            raise HTTPException(409, "Bu davetten ayrılınamaz; paylaşımı geri çekebilirsiniz.")
        if seat.location and group.choices and not group.decision:
            reset_ballot(group)
        forget_trip(group, seat)
        group.seats.remove(seat)
        group.revision += 1
        store_members(group)
        return {"left": True}
    return view(group, seat)
