import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConsentStorage } from '../src/consentStore';
import { choiceTitle, forgetRoom, loadRooms, memberStatus, mergePoints, needsSync, rememberRoom, renameRoom, roomAccess, roomChanges, roomKey, roomLink, stillReady, voteTimesDiffer } from '../src/roomStore';
import type { Group, Recommendation, RoomPoint } from '../src/types';

const memory = (): ConsentStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async k => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); } };
};
const key = (c: string) => c.repeat(43);

test('saved rooms keep only name, owner key and join link, newest first, at most ten', async () => {
  const store = memory();
  assert.deepEqual(await loadRooms(store), []);
  await rememberRoom({ name: 'Cuma ekibi', key: key('a'), join: key('b') }, store);
  await rememberRoom({ name: 'Okul', key: key('c'), join: key('d') }, store);
  assert.deepEqual((await loadRooms(store)).map(r => r.name), ['Okul', 'Cuma ekibi']);
  await renameRoom(key('a'), 'Cumartesi', store);
  assert.equal((await loadRooms(store))[1]!.name, 'Cumartesi');
  await forgetRoom(key('c'), store);
  assert.deepEqual(Object.keys(JSON.parse(store.data.get('ortayol-rooms')!)[0]).sort(), ['join', 'key', 'name']);
  for (let i = 0; i < 12; i++) await rememberRoom({ name: `R${i}`, key: `${i}`.padStart(43, 'x'), join: key('j') }, store);
  assert.equal((await loadRooms(store)).length, 10);
  assert.equal(roomLink(key('b')), `https://ortayol.web.tr/#oda=${key('b')}`);
});

test('broken or tampered storage is ignored', async () => {
  const store = memory();
  store.data.set('ortayol-rooms', '{not json');
  assert.deepEqual(await loadRooms(store), []);
  store.data.set('ortayol-rooms', JSON.stringify([{ name: 'X', key: 'short', join: key('b') }, { name: 'Y', key: key('a'), join: key('b') }]));
  assert.deepEqual((await loadRooms(store)).map(r => r.name), ['Y']);
});

const room = (seats: Group['seats'], more: Partial<Group> = {}): Group => ({ room: true, name: 'Cuma ekibi', seats, choices: [], expires_in: 7000, revision: 1, ...more });
const ayse = { id: 'seat-aaa', name: 'Ayşe', ready: true, travel_mode: 'transit' as const };
const can = { id: 'seat-ccc', name: 'Can', ready: true, travel_mode: null };
const points: RoomPoint[] = [{ id: 'seat-aaa', lat: 39.92, lng: 32.85, label: 'Ayşe', travel_mode: 'transit' }, { id: 'seat-ccc', lat: 39.94, lng: 32.8, label: 'Can', travel_mode: null }];
const withoutIds = points.map(({ id: _, ...point }) => point);

test('the form follows the room: new member, moved member, emptied form; nothing to do otherwise', () => {
  const now = room([ayse, can]), people = mergePoints(points, []);
  const synced = roomKey(now);
  assert.equal(needsSync(now, '', people), true);
  assert.equal(needsSync(now, synced, people), false);
  assert.equal(needsSync(room([ayse, can], { revision: 2 }), synced, people), true, 'a moved member only grows the revision');
  assert.equal(needsSync(room([ayse, can, { ...can, id: 'seat-ddd', name: 'Deniz' }]), synced, people), true);
  assert.equal(needsSync(room([ayse, can, { name: 'Deniz', ready: false }]), synced, people), false, 'joining without a point changes nothing');
  assert.equal(needsSync(now, synced, [{ label: 'Kişi 1', value: '', delta_weight: 1 }]), true, 'deleted meeting data is filled again');
  assert.equal(needsSync(room([ayse]), roomKey(room([ayse])), []), false, 'one point is not enough to fill the form');
});

test('a room without revision or seat ids shows who is ready', () => {
  const plain = room([{ name: 'Ayşe', ready: true }, { name: 'Can', ready: true }], { revision: undefined });
  const people = mergePoints(withoutIds, []);
  assert.equal(needsSync(plain, roomKey(plain), people), false);
  assert.equal(needsSync(room([{ name: 'Ayşe', ready: true }, { name: 'Can', ready: false }], { revision: undefined }), roomKey(plain), people), true);
});

test('weights stay with their person, also when two members share a name', () => {
  const first = mergePoints(points, []).map(p => p.label === 'Ayşe' ? { ...p, delta_weight: 1.5 } : p);
  const next = mergePoints([points[1]!, { ...points[0]!, lat: 40, label: 'Ayşe K.' }, { id: 'seat-eee', lat: 1, lng: 2, label: 'Ayşe' }], first);
  assert.deepEqual(next.map(p => [p.label, p.value, p.delta_weight, p.travel_mode]), [['Can', '39.94,32.8', 1, ''], ['Ayşe K.', '40,32.85', 1.5, 'transit'], ['Ayşe', '1,2', 1, '']]);
  const named = mergePoints([withoutIds[0]!, withoutIds[0]!], [{ ...first[0]!, seat: undefined }]);
  assert.deepEqual(named.map(p => p.delta_weight), [1.5, 1], 'without ids the name decides, once');
  assert.equal(mergePoints([{ lat: 1, lng: 2 }], [])[0]!.label, 'Kişi 1');
});

test('changes since the search are told by name, never by place', () => {
  const people = mergePoints(points, []);
  assert.deepEqual(roomChanges(points, people), []);
  assert.deepEqual(roomChanges(points, people.map(p => ({ ...p, delta_weight: 2 }))), [], 'a weight is not a change in the room');
  const lines = roomChanges([{ ...points[0]!, lat: 40 }, { id: 'seat-ddd', lat: 41, lng: 29, label: 'Deniz' }], people);
  assert.deepEqual(lines, ['Ayşe kişisinin başlangıç noktası değişti.', 'Odaya yeni kişi katıldı: Deniz.', 'Artık aramada yok: Can.']);
  assert.ok(!lines.join().match(/\d/));
  assert.deepEqual(roomChanges([points[0]!, { ...points[1]!, travel_mode: 'walking', label: 'Can B.' }], people), ['Can adını Can B. olarak değiştirdi.', 'Can B. kişisinin ulaşım şekli değişti.']);
});

test('with fewer than two points only those who withdrew leave the form', () => {
  const people = mergePoints(points, []).map(p => ({ ...p, delta_weight: 2 }));
  assert.deepEqual(stillReady(room([ayse, { ...can, ready: false }]), people), [people[0]]);
  assert.deepEqual(stillReady(room([]), people), []);
});

test('member rows show readiness and the transport the search will use', () => {
  assert.equal(memberStatus(can, 'transit'), 'Konum eklendi, Varsayılan (Toplu taşıma)');
  assert.equal(memberStatus(ayse, 'driving'), 'Konum eklendi, Toplu taşıma');
  assert.equal(memberStatus({ name: 'Ece', ready: false }, 'driving'), 'Konum bekleniyor');
  assert.match(memberStatus({ name: 'Ece', ready: false, managed: true }, 'driving'), /^Konumunu siz girin, Varsayılan \(/);
});

test('a vote knows that the results moved to other hours', () => {
  const results = [{ candidate: { id: 'p1' }, meeting_time: 'Salı 12 Ocak, 14:00' }, { candidate: { id: 'p2' }, meeting_time: null }] as Recommendation[];
  const vote = (first: string | null) => [{ id: 'p1', name: 'A', votes: 1, meeting_time: first }, { id: 'p2', name: 'B', votes: 0 }, { id: 'gone', name: 'C', votes: 0, meeting_time: 'x' }].map(c => ({ ...c, provider: 'google', attributions: [] }));
  assert.equal(voteTimesDiffer(vote('Salı 12 Ocak, 14:00'), results), false);
  assert.equal(voteTimesDiffer(vote('Cumartesi 9 Ocak, 16:00'), results), true);
  assert.equal(voteTimesDiffer([], results), false);
});
test('a choice is a place and, when known, a time', () => {
  assert.equal(choiceTitle({ name: 'Kordon Kahve', meeting_time: 'Cumartesi 9 Ocak, 16:00' }), 'Kordon Kahve, Cumartesi 9 Ocak, 16:00');
  assert.equal(choiceTitle({ name: 'Kordon Kahve', meeting_time: null }), 'Kordon Kahve');
});

test('step-free access follows the room and ends with its need, but not when the host asked as well', () => {
  const off = roomAccess(false, false, false), byRoom = roomAccess(off.on, off.fromRoom, true);
  assert.deepEqual([off, byRoom], [{ on: false, fromRoom: false }, { on: true, fromRoom: true }]);
  assert.deepEqual(roomAccess(byRoom.on, byRoom.fromRoom, true), byRoom);
  assert.deepEqual(roomAccess(byRoom.on, byRoom.fromRoom, false), off);
  const both = roomAccess(true, false, true);  // the host, a wish or a plan had it on already
  assert.deepEqual([both, roomAccess(both.on, both.fromRoom, false)], [{ on: true, fromRoom: false }, { on: true, fromRoom: false }]);
});
