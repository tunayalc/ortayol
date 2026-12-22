import { useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { Accessibility, CalendarClock, CheckCheck, DoorOpen, Save, Settings, Share2, Trash2, Undo2, UserMinus, UserPlus, X } from 'lucide-react-native';
import { Button, Card, Field, Fold, Heading, Hint, IconButton, Label, Notice, Segmented, Stepper, Text, styles, useTheme } from './components';
import { MoreButton, PersonBlock } from './PersonBlock';
import { PlaceField } from './PlaceField';
import { travelLabel, travelModes, weightLabel } from './domain';
import { Opened } from './reveal';
import { choiceTitle, memberStatus, readySeats, roomLink, voteTimesDiffer } from './roomStore';
import type { Group, TravelMode } from './types';
import type { Meeting } from './useMeeting';
import type { Room } from './useRoom';

function confirm(title: string, message: string, action: string) {
  return new Promise<boolean>(resolve => Alert.alert(title, message, [
    { text: 'Vazgeç', style: 'cancel', onPress: () => resolve(false) },
    { text: action, style: 'destructive', onPress: () => resolve(true) },
  ]));
}

/** Somebody moved, joined or left after the search: the results on screen no longer fit the group. The main button searches again. */
export function RoomChanges({ m, room: host }: { m: Meeting; room: Room }) {
  if (!host.room || !host.changes.length) return null;
  return <Notice>{[...host.changes, `${m.results ? 'Ekrandaki sonuçlar' : 'Başlatılan arama'} önceki bilgilere göre.`].join('\n')}</Notice>;
}

const busyRoom = (m: Meeting, host: Room) => host.working || host.loading || !!m.busy;
/** Opening the vote is the host's next step after a search, so it stands in the bar at the bottom.
 * Results of older starting points cannot be shared: the server refuses them as well. */
export function ballotAction(m: Meeting, host: Room): { label: string; disabled: boolean; onPress: () => void } | null {
  const results = m.results, top = results?.recommendations.slice(0, 3) || [];
  if (!results || !host.room || host.room.choices.length || host.changes.length || top.length < 2) return null;
  return { label: 'Sonuçları odada oylamaya aç', disabled: busyRoom(m, host) || m.resultsStale, onPress: () => void host.act(() => m.api.groupBallot(results.scenario.id, top.map(r => r.candidate.id)), '', true) };
}

/** What members voted on, and the announcement that ends the vote. A single result never goes to a vote and can be announced too. */
export function Decision({ m, room: host }: { m: Meeting; room: Room }) {
  const [changing, setChanging] = useState(false);
  const group = host.room, disabled = busyRoom(m, host);
  if (!group) return null;
  const canDecide = m.config?.capabilities?.group_decision_v1 === true;
  const results = m.results, first = results?.recommendations[0];
  if (!group.choices.length) {
    if (!results || !first || results.recommendations.length > 1 || host.changes.length || !canDecide) return null;
    return <Card gap={8}>
      <Label>{choiceTitle({ name: first.candidate.name, meeting_time: first.meeting_time })}</Label>
      <Button label="Kararı açıkla" icon={CheckCheck} tone="secondary" disabled={disabled || m.resultsStale} onPress={() => void host.act(() => m.api.decide(first.candidate.id, results.scenario.id), '', true)} />
      <Hint>Tek sonuç olduğu için oylama gerekmez. Odadaki herkes kararı kendi sayfasında görür.</Hint>
    </Card>;
  }
  const decided = group.choices.find(c => c.id === group.decision);
  // What the search on screen offers instead: another place, or the same one at another hour.
  const others = decided && canDecide && !host.changes.length && results ? results.recommendations.slice(0, 3).filter(r => r.candidate.id !== decided.id || voteTimesDiffer([decided], [r])) : [];
  return <Card gap={8}>
    <Heading small>{decided ? 'Grubun kararı' : 'Grup oyları'}</Heading>
    {decided ? <Label>{`${choiceTitle(decided)}. Odadaki herkes kararı kendi sayfasında görür. Siz değiştirene veya geri alana kadar geçerlidir.`}</Label> : <Hint>Oylar Ortayol sıralamasını değiştirmez. Yeni bir arama oylamayı sıfırlar.</Hint>}
    {!decided && results && !host.changes.length && voteTimesDiffer(group.choices, results.recommendations) && <>
      <Label>Sonuçlardaki saatler oylamadakinden farklı.</Label>
      <Button label="Oylamadaki saatleri güncelle" icon={CalendarClock} tone="secondary" disabled={disabled || m.resultsStale} onPress={() => void host.act(() => m.api.groupBallot(results.scenario.id, group.choices.map(c => c.id)), '', true)} />
    </>}
    {(!decided || group.choices.length > 1) && group.choices.map(c => <Choice key={c.id} choice={c} chosen={c.id === group.decision}
      onDecide={canDecide && !decided ? () => void host.act(() => m.api.decide(c.id)) : undefined} disabled={disabled} />)}
    {others.length > 0 && <Button label={changing ? 'Değiştirmekten vazgeç' : 'Kararı değiştir'} icon={changing ? X : CheckCheck} tone="secondary" disabled={disabled} onPress={() => setChanging(!changing)} />}
    {changing && others.map(r => <Button key={r.candidate.id} label={`Yeni karar: ${choiceTitle({ name: r.candidate.name, meeting_time: r.meeting_time })}`} tone="secondary" disabled={disabled || m.resultsStale}
      onPress={() => void host.act(() => m.api.decide(r.candidate.id, results!.scenario.id), '', true).then(ok => { if (ok) setChanging(false); })} />)}
    {canDecide && !decided && <Button label="Oylamayı iptal et" icon={X} tone="plain" disabled={disabled} onPress={() => void confirm('Oylama iptal edilsin mi?', 'Verilen oylar silinir; oda ve kişiler kalır.', 'Oylamayı iptal et').then(yes => { if (yes) void host.act(() => m.api.decide(null)); })} />}
    {canDecide && decided && <Button label="Kararı geri al" icon={Undo2} tone="plain" disabled={disabled} onPress={() => void host.act(() => m.api.decide(null))} />}
    {group.choices.some(c => c.provider === 'google') && <Hint>Google Maps</Hint>}
    {group.choices.flatMap(c => c.attributions || []).map((a, i) => <Hint key={i}>{a.provider}</Hint>)}
  </Card>;
}

function Choice({ choice: c, chosen, disabled, onDecide }: { choice: Group['choices'][number]; chosen: boolean; disabled: boolean; onDecide?: () => void }) {
  const t = useTheme();
  // On a narrow screen or with large letters the button goes below, instead of squeezing the name.
  return <View style={[styles.between, { flexWrap: 'wrap', justifyContent: 'flex-end', minHeight: 48, gap: 8 }]}>
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 110 }}><Text style={{ color: chosen ? t.accent : t.text, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{c.name}</Text>{c.meeting_time ? <Hint>{c.meeting_time}</Hint> : null}</View>
    <Label>{`${c.votes} oy`}</Label>
    {onDecide ? <Button label={`Kararı açıkla: ${c.name}`} text="Kararı açıkla" tone="plain" disabled={disabled} onPress={onDecide} /> : null}
  </View>;
}

/** One member: who and whether the place is there. Weight and removal open only for that member. */
function Member({ m, room: host, seat: s, index, disabled }: { m: Meeting; room: Room; seat: Group['seats'][number]; index: number; disabled: boolean }) {
  const t = useTheme(), [open, setOpen] = useState(false), [place, setPlace] = useState('');
  const room = host.room!, at = room.seats.slice(0, index + 1).filter(x => x.ready).length - 1;
  const listed = m.input.participants[at], person = s.ready && listed?.label === s.name ? listed : undefined;
  const voting = room.choices.length > 0 && !room.decision;  // nobody joins or leaves during a vote
  // The host enters the place of somebody they added: typed and searched, never this phone's location.
  const placing = s.managed && !room.choices.length && !m.hasScenario;
  const setSeat = (location: { lat: number; lng: number } | null) => void host.act(() => m.api.placeMember(index + 1, s.id, location, s.travel_mode));
  return <PersonBlock>
    <View style={[styles.between, { gap: 8 }]}>
      <View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{s.managed ? `${s.name} (siz eklediniz)` : s.name}</Text><Hint>{memberStatus(s, m.input.travelMode || 'driving')}</Hint></View>
      {person || !voting ? <MoreButton name={`${s.name} için ağırlık ve çıkarma`} lines={[person ? weightLabel(person.delta_weight) : 'Düzenle']} open={open} onPress={() => setOpen(!open)} /> : null}
    </View>
    {placing && !s.ready ? <PlaceField label={`${s.name} nereden gelecek?`} placeholder="Yer adı, ör. Ankara Kalesi" value={place} maxLength={200} api={m.api} disabled={disabled} editable={!disabled} onChangeText={setPlace} onPick={found => setSeat({ lat: found.lat, lng: found.lng })} /> : null}
    {open && <Opened style={{ gap: 8 }}>
      {person && <><Stepper label={`${s.name} ağırlığı`} title="Ağırlık" min={0.5} max={2} step={0.5} suffix="×" value={person.delta_weight} disabled={disabled}
        onChange={delta_weight => m.changePerson(at, { delta_weight })} />
        <Hint>Ağırlığı yüksek kişiye yakın yerler öne çıkar.</Hint></>}
      {placing && s.ready ? <Button label={`${s.name} için konumu değiştir`} tone="secondary" disabled={disabled} onPress={() => setSeat(null)} /> : null}
      {!voting && <Button label={`${s.name} kişisini odadan çıkar`} icon={UserMinus} tone="danger" disabled={disabled} onPress={() => void host.act(() => m.api.removeMember(index + 1, s.id))} />}
    </Opened>}
  </PersonBlock>;
}

/** A person who will not open the link. */
function AddMember({ m, room: host, disabled }: { m: Meeting; room: Room; disabled: boolean }) {
  const [name, setName] = useState(''), [mode, setMode] = useState<TravelMode | ''>('');
  return <Fold title="Bağlantıyı açmayacak birini ekleyin" icon={UserPlus}>
    <Field label="Kişinin adı" value={name} maxLength={40} editable={!disabled} onChangeText={setName} />
    <Segmented label="Eklenecek kişinin ulaşımı" items={['Varsayılan', ...travelModes.map(x => x.label)]} disabled={disabled} value={travelLabel(mode) || 'Varsayılan'}
      onChange={label => setMode(travelModes.find(x => x.label === label)?.id || '')} />
    <Button label="Kişi ekle" icon={UserPlus} tone="secondary" disabled={disabled || !name.trim()} onPress={() => void host.act(async () => {
      const added = await m.api.addMember(name.trim(), mode); setName(''); setMode(''); return added;
    })} />
    <Hint>Bu kişinin konumunu siz girersiniz. Kayıtlı odada yalnızca adı kalır, konumu her buluşmada yeniden girilir.</Hint>
  </Fold>;
}

/** Saving, renaming and closing: needed once in a while. */
function RoomSettings({ room: host, disabled }: { room: Room; disabled: boolean }) {
  const { room, join } = host;
  const [open, setOpen] = useState(false), [typed, setTyped] = useState<string | null>(null);
  if (!room) return null;
  const name = typed ?? room.name ?? '', done = (ok: boolean) => { if (ok) setTyped(null); };
  return <Fold title="Oda ayarları" summary={room.saved ? 'Adını değiştirin veya buluşmayı bitirin' : 'Odayı kaydedin veya kapatın'} icon={Settings} open={open} onToggle={setOpen}>
    {!room.saved ? <>
      {join ? <Hint>Bağlantı, oda açıkken ve son kullanımdan iki saat sonrasına kadar çalışır. Daha sonra katılacaklar varsa odayı kaydedin.</Hint> : null}
      <Field label="Sık buluşuyorsanız odayı kaydedin" placeholder="Oda adı" value={name} maxLength={40} editable={!disabled} onChangeText={setTyped} />
      <Button label="Odayı kaydet" icon={Save} tone="secondary" disabled={disabled || !name.trim()} onPress={() => void host.save(name, join).then(done)} />
      <Hint>Kayıtta oda adı ile üyelerin (sizin eklediğiniz kişiler dahil) adları ve ulaşım tercihleri tutulur; konumlar tutulmaz. 90 gün kullanılmazsa silinir.</Hint>
    </> : <>
      <Field label="Oda adı" value={name} maxLength={40} editable={!disabled} onChangeText={setTyped} />
      <Button label="Adı değiştir" tone="secondary" disabled={disabled || !name.trim() || name.trim() === room.name} onPress={() => void host.rename(name).then(done)} />
    </>}
    <Button label={room.saved ? 'Bu buluşmayı bitir' : 'Odayı kapat'} tone="danger" disabled={disabled} onPress={() => { setOpen(false); setTyped(null); void host.close(); }} />
  </Fold>;
}

function NewRoom({ room: host, disabled }: { room: Room; disabled: boolean }) {
  const [name, setName] = useState('');
  return <View style={{ gap: 12 }}>
    {host.loading && <Hint>Oda bilgisi yükleniyor…</Hint>}
    <Field label="Oda adı" placeholder="Örn. Cuma ekibi" value={name} maxLength={40} editable={!disabled} onChangeText={setName} />
    <Button label="Oda kur" icon={DoorOpen} disabled={disabled} onPress={() => void host.create(name)} />
    {host.rooms.length > 0 && <View style={{ gap: 8 }}><Heading small>Kayıtlı odalarım</Heading>
      {host.rooms.map(r => <View key={r.key} style={[styles.between, { gap: 8 }]}>
        <View style={{ flex: 1 }}><Button label={`${r.name} odasını aç`} tone="secondary" disabled={disabled} onPress={() => void host.open(r)} /></View>
        <IconButton label={`${r.name} kaydını sil`} icon={Trash2} disabled={disabled} onPress={() => void confirm('Oda kaydı silinsin mi?', `"${r.name}" odası ve üye adları silinir. Bu geri alınamaz.`, 'Sil').then(yes => { if (yes) void host.forget(r); })} />
      </View>)}
    </View>}
  </View>;
}

/** One shareable link: friends join with their own name and starting point; the host only sets weights.
 * The link and who has joined come first. The vote and the decision stand beside the results they are about. */
export function RoomHost({ m, room: host }: { m: Meeting; room: Room }) {
  const t = useTheme();
  const { room, join } = host, disabled = busyRoom(m, host);
  if (!room) return <NewRoom room={host} disabled={disabled} />;
  const ready = readySeats(room).length, capacity = room.capacity || 8;
  return <View style={{ gap: 12 }}>
    <RoomChanges m={m} room={host} />
    <Heading small>{room.name}{room.saved ? ' (kayıtlı)' : ''}</Heading>
    {join ? <Button label="Oda bağlantısını paylaş" icon={Share2} tone={ready < 2 ? 'primary' : 'secondary'} disabled={disabled} onPress={() => void host.act(async () => { await Share.share({ message: `${room.name} odasına katıl, başlangıç noktanı ekle: ${roomLink(join)}` }); })} />
      : <Notice error>Bu odanın bağlantısı bu cihazda yok.</Notice>}
    <Hint>Siz de bağlantıyı açıp kendi yerinizi ekleyebilirsiniz. Üyeler birbirinin konumunu görmez.</Hint>
    <Label>{`Katılanlar (${room.seats.length}/${capacity}), konum ekleyen: ${ready}`}</Label>
    {!room.seats.length && <Hint>Henüz kimse katılmadı.</Hint>}
    {ready < 2 && room.seats.length > 0 && <Notice>Arama için en az iki kişinin konum eklemesi gerekiyor.</Notice>}
    {room.seats.map((s, i) => <Member key={s.id || i} m={m} room={host} seat={s} index={i} disabled={disabled} />)}
    {/* Never who: only that the group needs it. */}
    {room.step_free && <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><Accessibility size={18} color={t.accent} /><View style={{ flex: 1 }}><Label>Grupta basamaksız erişim ihtiyacı var; arama buna göre yapılır.</Label></View></View>}
    {room.choices.length > 0 ? <Hint>{room.decision ? 'Karar açıklandı. Öneriler adımında görebilir veya değiştirebilirsiniz.' : 'Oylama açık. Oylar ve karar Öneriler adımında.'}</Hint>
      : room.seats.length < capacity ? <AddMember m={m} room={host} disabled={disabled} /> : null}
    <RoomSettings room={host} disabled={disabled} />
  </View>;
}
