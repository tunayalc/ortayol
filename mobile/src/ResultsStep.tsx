import { useState, type Ref } from 'react';
import { Pressable, View, useWindowDimensions, type HostInstance } from 'react-native';
import { CalendarClock, ChevronRight, Info, PencilLine, Trash2, Users } from 'lucide-react-native';
import { Button, Fold, Heading, Hint, Label, Notice, Section, Text, styles, useLargeText, useTheme } from './components';
import { anyoneByTransit, emptyActions, factLine, splitNotes, splitReasons, tripLine } from './domain';
import { GuideArt } from './HowTo';
import { PlaceComparison } from './PlaceComparison';
import { GoogleMark, PlaceActions, PlaceDetails } from './PlaceDetails';
import { Decision, RoomChanges } from './RoomHost';
import type { Step } from './steps';
import type { Recommendation } from './types';
import type { Meeting } from './useMeeting';
import type { Room } from './useRoom';

export const resultCount = (count: number) => count ? `${count} öneri bulundu.` : 'Uygun mekân bulunamadı.';

export function ResultsStep({ m, room, disabled, heading, onTime, onEdit, onDelete }: { m: Meeting; room: Room; disabled: boolean; heading: Ref<HostInstance>; onTime: () => void; onEdit: (step?: Step) => void; onDelete: () => void }) {
  const t = useTheme(), [shown, setShown] = useState('');
  const places = m.results?.recommendations || [];
  const { open: why, folded: notes } = splitNotes(places.length ? m.results?.warnings || [] : [], places, Boolean(m.input.timeWindow));
  const roomMode = m.entry === 'room';
  return <Section>
    <View style={[styles.between, { flexWrap: 'wrap' }]}><View style={{ flexShrink: 1 }}><Heading ref={heading}>Buluşma seçenekleri</Heading>
      {m.results ? <Text accessibilityLiveRegion="polite" style={{ color: t.secondary, fontSize: 14 }}>{resultCount(places.length)}</Text> : null}</View>{places.length ? <GoogleMark /> : null}</View>
    {m.outdated ? <Notice>Son değişiklikler sonuçlara yansımadı; önceki sıralama gösteriliyor.</Notice> : null}
    {roomMode && <RoomChanges m={m} room={room} />}
    {!m.results && (m.hasScenario ? <Label secondary>Arama henüz tamamlanmadı. Başarılı rotalar korunur; yeniden denemede eksikler tamamlanır.</Label> : <Nothing />)}
    {m.results && !places.length ? <NoResults m={m} disabled={disabled} onTime={() => m.canRerankTime ? onTime() : onEdit()} /> : null}
    {roomMode && <Decision m={m} room={room} />}
    {why.map(line => <Notice key={line}>{line}</Notice>)}
    {why.length > 0 && !anyoneByTransit(m.input) ? <Button label="Ulaşımı değiştir ve yeniden ara" icon={Users} tone="secondary" disabled={disabled} onPress={() => onEdit('people')} /> : null}
    {places.map(place => <ResultCard key={place.candidate.id} place={place} onOpen={() => setShown(place.candidate.id)} onError={m.setError} />)}
    {notes.length ? <Fold title={`Süreler hakkında ${notes.length} not`} icon={Info}>{notes.map(line => <Label key={line} secondary>{line}</Label>)}</Fold> : null}
    {m.results && <PlaceComparison key={m.results.scenario.id} items={places} />}
    {m.hasScenario && <View style={styles.row}>
      {m.canRerankTime && places.length ? <Button label="Günü veya saati değiştir" icon={CalendarClock} tone="secondary" disabled={disabled} onPress={onTime} /> : null}
      <Button label="Düzenle ve yeniden ara" icon={PencilLine} tone="secondary" onPress={() => onEdit()} disabled={disabled} />
      <Button label="Buluşmayı sil" icon={Trash2} tone="danger" onPress={onDelete} disabled={disabled} />
    </View>}
    <PlaceDetails place={places.find(place => place.candidate.id === shown) || null} onClose={() => setShown('')} />
  </Section>;
}

function Nothing() {
  const t = useTheme();
  return <View style={{ alignItems: 'center', gap: 8, padding: 16 }}>
    <GuideArt scene="result" width={240} />
    <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }}>Öneriler burada görünecek</Text>
    <Text style={{ color: t.secondary, fontSize: 14, lineHeight: 21, textAlign: 'center' }}>Yeri ve kişileri girip “Buluşma yeri bul”a basın. Herkesin ne kadar yol gideceğini birlikte görürsünüz.</Text>
  </View>;
}

/** Enough to choose by; a tap anywhere opens the rest. */
function ResultCard({ place: r, onOpen, onError }: { place: Recommendation; onOpen: () => void; onError: (message: string) => void }) {
  const t = useTheme(), { width } = useWindowDimensions(), large = useLargeText(), first = r.rank === 1;
  const score = `%${Math.round(r.score * 100)} uyum`, scoreText = <Text style={{ color: t.accent, fontSize: 14, fontWeight: '700' }}>{score}</Text>;
  const below = width < 360 || large;  // the name needs the whole line
  const lines = [r.meeting_time, tripLine(r), factLine(r)].filter(Boolean) as string[];
  return <View style={{ backgroundColor: t.surface, borderRadius: 12, borderWidth: 1, borderColor: first ? t.primary : t.divider }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${r.rank}. öneri: ${r.candidate.name}`} aria-valuetext={[score, ...lines].join(', ')} accessibilityHint="Ayrıntıları açar" onPress={onOpen}
      style={({ pressed }) => ({ paddingHorizontal: 14, paddingTop: 12, gap: 4, borderTopLeftRadius: 11, borderTopRightRadius: 11, backgroundColor: pressed ? t.accentTint : 'transparent' })}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: first ? t.primary : t.accentTint }}><Text maxFontSizeMultiplier={1.3} style={{ color: first ? t.onPrimary : t.text, fontSize: 14, fontWeight: '700' }}>{r.rank}</Text></View>
        <View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{r.candidate.name}</Text>{below ? scoreText : null}</View>
        {below ? null : scoreText}
        <ChevronRight size={18} color={t.secondary} />
      </View>
      {r.meeting_time ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><CalendarClock size={16} color={t.accent} /><Text style={{ flex: 1, color: t.text, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{r.meeting_time}</Text></View> : null}
      <Text style={{ color: r.fairness?.label === 'Dengesiz' ? t.warning : t.text, fontSize: 15, lineHeight: 20 }}>{tripLine(r)}</Text>
      <Hint>{factLine(r)}</Hint>
      {r.candidate.attributions?.length ? <Hint>{r.candidate.attributions.map(a => a.provider).join(', ')}</Hint> : null}
    </Pressable>
    <PlaceActions place={r} onError={onError} />
  </View>;
}

/** The server's reason, and what can be changed without a new search. */
function NoResults({ m, disabled, onTime }: { m: Meeting; disabled: boolean; onTime: () => void }) {
  const { reasons, notes } = splitReasons(m.results?.warnings || []);
  const fixes = { conditions: ['Kesin koşulları kaldır', () => m.setPreferences({ ...m.preferences, conditions: undefined })],
    duration: ['Süre sınırını kaldır', () => m.setPreferences({ ...m.preferences, maxMinutes: null })],
    rating: ['Puan sınırını kaldır', () => m.setPreferences({ ...m.preferences, minRating: null })],
    time: ['Günü veya saati değiştir', onTime], accessible: null } as const;  // step-free access needs a new search: the button below
  return <View style={{ gap: 12 }}><Notice>{['Bu koşullara uygun mekân bulunamadı.', ...(reasons.length ? reasons : ['Önceliklerden puan veya süre sınırını değiştirebilirsiniz.'])].join('\n')}</Notice>
    {emptyActions(reasons, m.preferences, m.input).map(action => fixes[action] && <Button key={action} label={fixes[action][0]} tone="secondary" disabled={disabled} onPress={fixes[action][1]} />)}
    {notes.map(line => <Label key={line} secondary>{line}</Label>)}
  </View>;
}
