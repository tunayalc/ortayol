import type { ConsentStorage } from './consentStore';
import { travelModes } from './domain';
import type { Group, Participant, Recommendation, RoomChoice, RoomPoint, TravelMode } from './types';

// Saved rooms (name, owner key, join token) stay on this device in the secure store.
export type SavedRoom = { name: string; key: string; join: string };
const KEY = 'ortayol-rooms';
const MAX = 10;

function valid(room: unknown): room is SavedRoom {
  const r = room as SavedRoom;
  return !!r && typeof r.name === 'string' && /^[A-Za-z0-9_-]{43}$/.test(r.key) && /^[A-Za-z0-9_-]{43}$/.test(r.join);
}

export async function loadRooms(storage: ConsentStorage): Promise<SavedRoom[]> {
  try { const value = JSON.parse((await storage.get(KEY)) || '[]'); return Array.isArray(value) ? value.filter(valid) : []; } catch { return []; }
}

async function write(rooms: SavedRoom[], storage: ConsentStorage) {
  await storage.set(KEY, JSON.stringify(rooms.slice(0, MAX)));
}

export async function rememberRoom(room: SavedRoom, storage: ConsentStorage) {
  await write([room, ...(await loadRooms(storage)).filter(r => r.key !== room.key)], storage);
}
export async function renameRoom(key: string, name: string, storage: ConsentStorage) {
  await write((await loadRooms(storage)).map(r => r.key === key ? { ...r, name } : r), storage);
}
export async function forgetRoom(key: string, storage: ConsentStorage) {
  await write((await loadRooms(storage)).filter(r => r.key !== key), storage);
}
export const roomLink = (join: string) => `https://ortayol.web.tr/#oda=${join}`;

// Room rules without React, so they can be tested on their own.
type Seat = Group['seats'][number];
const seatName = (seat: Seat, index: number) => seat.name || `Kişi ${index + 1}`;
export const readySeats = (room: Group) => room.seats.filter(s => s.ready);
/** Two members may share a name, so the seat id decides; without one the name does. */
const isPerson = (person: Participant, seat: string | null | undefined, label: string) => person.seat && seat ? person.seat === seat : person.label === label;
function take(people: Participant[], test: (person: Participant) => boolean): Participant | undefined {
  const at = people.findIndex(test);
  return at < 0 ? undefined : people.splice(at, 1)[0];
}

/** Changes whenever the starting points of a room may have changed. The revision is optional. */
export const roomKey = (room: Group) =>
  JSON.stringify([room.revision ?? null, readySeats(room).map((s, i) => [s.id || '', seatName(s, i), s.travel_mode || ''])]);

/** Whether the search form is behind the room. Deleting the meeting data empties the form although nobody moved. */
export function needsSync(room: Group, synced: string, people: Participant[]): boolean {
  if (roomKey(room) !== synced) return true;
  const ready = readySeats(room);
  return ready.length >= 2 && (people.length !== ready.length || ready.some((s, i) => people[i]!.label !== seatName(s, i)));
}

/** Members' points as search participants; a weight the host already set stays with the same person. */
export function mergePoints(points: RoomPoint[], current: Participant[]): Participant[] {
  const left = [...current];
  return points.map((point, i) => {
    const label = point.label || `Kişi ${i + 1}`;
    return { label, value: `${point.lat},${point.lng}`, delta_weight: take(left, p => isPerson(p, point.id, label))?.delta_weight ?? 1,
      travel_mode: point.travel_mode || '', place: '', ...(point.id ? { seat: point.id } : {}) };
  });
}

/** What is different between the searched people and the room now, in plain words; never where anybody is. */
export function roomChanges(points: RoomPoint[], people: Participant[]): string[] {
  const left = [...people], lines: string[] = [], joined: string[] = [];
  const same = (a: Participant, b: Participant) => a.label === b.label && a.value === b.value && (a.travel_mode || '') === (b.travel_mode || '');
  for (const next of mergePoints(points, people).filter(p => !take(left, old => isPerson(old, p.seat, p.label) && same(old, p)))) {
    const before = take(left, p => isPerson(p, next.seat, next.label));
    if (!before) { joined.push(next.label); continue; }
    if (before.label !== next.label) lines.push(`${before.label} adını ${next.label} olarak değiştirdi.`);
    if (before.value !== next.value) lines.push(`${next.label} kişisinin başlangıç noktası değişti.`);
    if ((before.travel_mode || '') !== next.travel_mode) lines.push(`${next.label} kişisinin ulaşım şekli değişti.`);
  }
  if (joined.length) lines.push(`Odaya yeni kişi katıldı: ${joined.join(', ')}.`);
  if (left.length) lines.push(`Artık aramada yok: ${left.map(p => p.label).join(', ')}.`);
  return lines;
}

/** Too few points to ask the server for them: keep only the people who still share one. */
export function stillReady(room: Group, people: Participant[]): Participant[] {
  const left = [...people];
  return readySeats(room).map((s, i) => take(left, p => isPerson(p, s.id, seatName(s, i)))).filter(p => p !== undefined);
}

/** What the host sees about a member: whether a point is there and the transport the search will use. */
export function memberStatus(seat: Seat, fallback: TravelMode): string {
  const name = (id: TravelMode) => travelModes.find(x => x.id === id)!.label;
  const state = seat.ready ? 'Konum eklendi' : seat.managed ? 'Konumunu siz girin' : 'Konum bekleniyor';
  if (seat.travel_mode) return `${state}, ${name(seat.travel_mode)}`;
  return seat.ready || seat.managed ? `${state}, Varsayılan (${name(fallback)})` : state;
}

export const choiceTitle = (choice: Pick<RoomChoice, 'name' | 'meeting_time'>) => [choice.name, choice.meeting_time].filter(Boolean).join(', ');

/** The results were compared for another day or other hours after the vote was opened. */
export function voteTimesDiffer(choices: Group['choices'], results: Recommendation[]): boolean {
  return choices.some(c => results.some(r => r.candidate.id === c.id && (r.meeting_time || '') !== (c.meeting_time || '')));
}

/** The step-free switch of the search follows the room's need. When the need ends the switch goes off again, unless the
 * host, a typed wish or a plan asked for it as well: `fromRoom` says that only the room did. */
export function roomAccess(on: boolean, fromRoom: boolean, needed: boolean) {
  return { on: needed || (on && !fromRoom), fromRoom: needed && (fromRoom || !on) };
}
