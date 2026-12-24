import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError } from './api';
import { makeParticipants } from './domain';
import * as store from './roomStore';
import { mergePoints, needsSync, readySeats, roomAccess, roomChanges, roomKey, stillReady, type SavedRoom } from './roomStore';
import { secureConsentStorage as storage } from './secureConsentStorage';
import type { Group, Participant, RoomPoint, SearchInput } from './types';
import type { Meeting } from './useMeeting';

const POLL_MS = 7000;
export const TOO_FEW = 'Arama için odada en az iki kişinin konum eklemesi gerekiyor.';

/** The host's room. Called once in MobileApp so that nothing here is lost when the step changes.
 * `active`: the room entry is selected, on whichever step. Only then is the room polled and copied into the form.
 * `prepareSearch()` runs right before a search: its people are newer than the `input` the caller has captured.
 * `changes`: what is different since the results on screen, in Turkish sentences; `prepareSearch()` settles it. */
export function useRoom(m: Meeting, active: boolean) {
  const [room, setRoom] = useState<Group | null>(null);
  const [known, setKnown] = useState(false);  // the server has said whether a room is open
  const [rooms, setRooms] = useState<SavedRoom[]>([]);
  const [openedKey, setOpenedKey] = useState('');
  const [working, setWorking] = useState(false), [notice, setNotice] = useState('');
  const [offline, setOffline] = useState(false);
  const [change, setChange] = useState<{ key: string; lines: string[] } | null>(null);
  const synced = useRef('');        // roomKey of the points now in the form
  const guests = useRef<string[]>([]);  // points of other people that were copied into the form
  const weights = useRef<Participant[]>([]);  // who had which weight, without places, while the host types people in
  const lock = useRef(false), polling = useRef(false);
  const turn = useRef(0);           // an answer that started before a newer one is dropped
  const closing = useRef('');       // what to say if the room is gone after the host asked to close it and the answer was lost
  const live = useRef({ m, active, room, known, change });
  live.current = { m, active, room, known, change };

  function show(next: Group | null) { closing.current = ''; live.current.room = next; setRoom(next); setKnown(true); }
  /** Takes the guests out of the form; a list the host typed is left alone. */
  function dropPeople(rest: Participant[]) {
    const copied = guests.current;
    guests.current = [];
    live.current.m.setParsed([]);
    live.current.m.setInput(current => current.participants.some(p => copied.includes(p.value)) ? { ...current, participants: rest } : current);
  }
  function gone(message: string) {
    turn.current++; synced.current = ''; weights.current = [];
    show(null); setOpenedKey(''); setChange(null); setNotice(message);
    if (guests.current.length && !live.current.m.hasScenario) dropPeople([]);
  }
  function fill(next: Group, people: (current: Participant[]) => Participant[], needed = Boolean(next.step_free)) {
    synced.current = roomKey(next); setChange(null);
    const { m } = live.current, access = roomAccess(Boolean(m.input.accessible), m.accessFromRoom.current, needed);
    m.accessFromRoom.current = access.fromRoom;
    m.setParsed([]);
    m.setInput(current => ({ ...current, participants: people(current.participants), accessible: access.on }));
    return access.on;
  }

  function withWeights(points: RoomPoint[]) {
    const kept = weights.current;
    weights.current = [];
    return (current: Participant[]) => mergePoints(points, current.length ? current : kept);
  }

  /** Keeps the form in step with the room, but never swaps points under a running search or its results. */
  async function sync(next: Group) {
    const { m, change } = live.current;
    const key = roomKey(next);
    if (m.busy || (m.hasScenario && key === change?.key) || !needsSync(next, synced.current, m.input.participants)) return;
    const started = turn.current;
    const points = readySeats(next).length >= 2 ? await m.api.groupLocations() : [];
    const now = live.current;
    if (started !== turn.current || !now.active || now.m.busy) return;
    if (now.m.hasScenario) {
      const lines = roomChanges(points, now.m.input.participants);
      if (next.step_free && !now.m.input.accessible) lines.push('Grupta basamaksız erişim ihtiyacı bildirildi.');
      if (!lines.length) synced.current = key;
      setChange(lines.length ? { key, lines } : null);
    } else if (points.length) {
      guests.current = mergePoints(points, []).map(p => p.value);
      const merge = withWeights(points);
      fill(next, merge); now.m.setError('');  // it was about the group as it was before
    }
    else fill(next, current => stillReady(next, current));
  }
  async function accept(next: Group | null) {
    turn.current++;
    if (!next?.room) {
      if (live.current.room) gone(closing.current || 'Odanın süresi doldu. Kayıtlı bir odayı yeniden açabilir veya yeni oda kurabilirsiniz.');
      else show(null);
      return;
    }
    show(next);
    try { await sync(next); }
    catch (e) { if (e instanceof ApiError && e.status === 401) throw e; /* the next poll copies the points */ }
  }

  async function poll(force = false) {
    const { m, active, room, known } = live.current;
    if (!active || lock.current || polling.current || AppState.currentState !== 'active' || (known && !room && !force)) return;
    polling.current = true;
    const started = turn.current;
    try {
      const next = await m.api.group();
      if (started !== turn.current || !live.current.active) return;
      setOffline(false);
      if (!known) setNotice('');
      await accept(next);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 401) void live.current.m.refresh();
      else if (started !== turn.current) return;
      else if (status === 404) await accept(null);
      // Any other failure says nothing about the room: keep it and ask again.
      else if (live.current.known) setOffline(true);
      else setNotice(e instanceof Error ? e.message : 'Oda bilgisi alınamadı.');
    } finally { polling.current = false; }
  }

  /** One host action at a time; the room it returns replaces the one on screen. Resolves to whether it worked.
   * `results`: the action shares the results on screen, so a conflict means that they no longer fit the room. */
  async function act(action: () => Promise<Group | null | void>, done = '', results = false) {
    if (lock.current || live.current.m.busy) return false;
    lock.current = true; turn.current++; setWorking(true); setNotice('');
    try {
      const next = await action();
      setOffline(false);
      if (next) await accept(next);
      if (done) setNotice(done);
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Oda işlemi tamamlanamadı.';
      setNotice(message);
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 401) void live.current.m.refresh();
      // The room is not what the screen shows: look again.
      if (status === 404 || status === 409) await m.api.group().then(accept).catch(() => {});
      const now = live.current.room;
      if (results && now && (/Yeniden arayın/.test(message) || (status === 409 && !now.choices.length))) { setNotice(''); setChange(current => current || { key: roomKey(now), lines: [message] }); }
      return false;
    } finally { lock.current = false; setWorking(false); }
  }

  useEffect(() => {
    if (!active) return;
    void store.loadRooms(storage).then(setRooms);
    void poll(true);
    const timer = setInterval(() => void poll(), POLL_MS);
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void poll(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [active]);
  // Deleting or replacing the search empties the form and ends its vote on the server.
  const idle = active && !m.busy && !m.hasScenario;
  useEffect(() => {
    if (room) void poll();
    else if (idle && known && guests.current.length) dropPeople([]);
  }, [idle, m.results?.scenario.id]);

  // Somebody in the room needs step-free access, so the search has to follow. It goes off again with the need or the room,
  // but neither under the results that were found with it nor in the middle of a search.
  const needed = active && Boolean(room?.step_free), searching = Boolean(m.busy);
  useEffect(() => {
    if (searching || m.hasScenario) return;
    const on = Boolean(m.input.accessible), next = roomAccess(on, m.accessFromRoom.current, needed);
    m.accessFromRoom.current = next.fromRoom;
    if (next.on !== on) m.setInput(current => ({ ...current, accessible: next.on }));
  }, [needed, m.hasScenario, searching]);

  /** `again`: a new search replaces the one on screen. Otherwise an unfinished one goes on, with the setting it began with. */
  async function prepareSearch(again = false): Promise<Pick<SearchInput, 'participants' | 'accessible'> | null> {
    const { m, active } = live.current;
    if (!active) return null;
    turn.current++;
    const next = await m.api.group();
    if (!next?.room) { await accept(null); setNotice(''); throw new Error('Açık bir oda yok. Kişiler adımından oda kurun ya da kayıtlı odanızı açın.'); }
    show(next);
    if (readySeats(next).length < 2) throw new Error(TOO_FEW);
    const points = await m.api.groupLocations();
    const people = withWeights(points)(live.current.m.input.participants);
    guests.current = people.map(p => p.value);
    const goesOn = m.hasScenario && !again && m.accessFromRoom.current;
    return { participants: people, accessible: fill(next, () => people, Boolean(next.step_free) || goesOn) };
  }

  /** The host goes back to typing people in: the guests' names and points leave the form, the room stays open. */
  function leave() {
    turn.current++; synced.current = '';
    setChange(null); setNotice('');
    if (!guests.current.length) return;
    weights.current = live.current.m.input.participants.map(p => ({ ...p, value: '' }));
    dropPeople(makeParticipants(3));
  }

  const refreshRooms = async () => setRooms(await store.loadRooms(storage));
  return {
    room, rooms, working, act, prepareSearch, leave,
    notice: notice || (offline && room ? 'Oda bilgisi güncellenemiyor. Bağlantınız gelince kendiliğinden yenilenir.' : ''),
    dismiss: notice ? () => setNotice('') : undefined,
    hush: () => setNotice(''),
    /** The room was closed from outside this hook, so nobody has to be told that it ended. */
    ended: () => gone(''),
    loading: !known && !notice,
    // A new search that could not start has already brought the newest people into the form, so there is nothing left to compare.
    changes: active && room && m.hasScenario && (change?.lines || (m.otherSearch && !m.busy && ['Oda bilgileri değişti.'])) || [],
    join: room?.join || rooms.find(r => r.key === openedKey)?.join || '',
    stepFree: needed,
    create: (name: string) => act(async () => {
      if (!known) { const mine = await m.api.group(); if (mine?.room) return mine; }
      setOpenedKey(''); m.setError('');  // it may say that no room is open
      return m.api.createRoom(name.trim() || 'Oda');
    }),
    open: (saved: SavedRoom) => act(async () => { m.setError(''); const opened = await m.api.openRoom(saved.key); synced.current = ''; setOpenedKey(saved.key); return opened; }),
    save: (name: string, join: string) => act(async () => {
      const saved = await m.api.saveRoom(name.trim());
      if (saved.owner_key && (saved.join || join)) await store.rememberRoom({ name: saved.name || name.trim(), key: saved.owner_key, join: (saved.join || join)! }, storage);
      await refreshRooms(); setOpenedKey(saved.owner_key || '');
      return saved;
    }, 'Oda kaydedildi. Aynı bağlantı sonraki buluşmalarda da çalışır; konumlar her seferinde yeniden eklenir.'),
    rename: (name: string) => act(async () => {
      const renamed = await m.api.renameRoom(name.trim());
      if (openedKey) { await store.renameRoom(openedKey, renamed.name || name.trim(), storage); await refreshRooms(); }
      return renamed;
    }),
    close: () => act(async () => { const done = closing.current = room?.saved ? 'Buluşma bitti; oda kayıtlı kalıyor.' : 'Oda kapatıldı.'; await m.api.closeGroup(); gone(done); }),
    forget: (saved: SavedRoom) => act(async () => {
      try { await m.api.forgetRoom(saved.key); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
      await store.forgetRoom(saved.key, storage); await refreshRooms();
    }, 'Oda kaydı silindi.'),
  };
}
export type Room = ReturnType<typeof useRoom>;
