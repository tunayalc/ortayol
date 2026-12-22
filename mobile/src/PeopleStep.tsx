import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronDown, ChevronUp, LocateFixed } from 'lucide-react-native';
import { Field, Heading, Hint, IconButton, Label, Notice, Section, Segmented, Stepper, Text, Toggle, Wrong, styles, useTheme } from './components';
import { anyoneByTransit, makeParticipants, travelLabel, travelModes, weightLabel } from './domain';
import { MoreButton, PersonBlock } from './PersonBlock';
import { PlaceField } from './PlaceField';
import { LockedNote, type StepProps } from './PlaceStep';
import { Opened } from './reveal';
import { RoomHost } from './RoomHost';
import type { Participant, TravelMode } from './types';
import type { Room } from './useRoom';

const DEFAULT = 'Varsayılan';

export function PeopleStep({ m, room, disabled, offline, locating, heading, problem, field, onLocate, onEdit }: StepProps & { room: Room; offline: boolean; locating: boolean; onLocate: () => void; onEdit: () => void }) {
  const roomMode = m.entry === 'room', open = !m.locked;  // the fields of a finished search stand still
  const stepFreeRoom = roomMode && room.stepFree;
  const mode = m.input.travelMode || 'driving';
  const [choosing, setChoosing] = useState(false);
  const transport = <SelectButton label="Varsayılan ulaşım" value={travelLabel(mode)!} open={choosing} disabled={disabled} onPress={() => setChoosing(!choosing)} />;
  const transports = choosing ? <Segmented label="Varsayılan ulaşım" items={travelModes.map(x => x.label)} value={travelLabel(mode)!} disabled={disabled}
    onChange={label => { m.change({ ...m.input, travelMode: travelModes.find(x => x.label === label)!.id }); setChoosing(false); }} /> : null;
  // Known here already, and here it can be changed; after the search it would be too late.
  const noHours = open && m.input.timeWindow && !anyoneByTransit(m.input) ? <Notice>Saat önerisi için en az bir kişi toplu taşımayla gelmeli.</Notice> : null;

  return <Section>
    <Heading ref={heading}>Kimler geliyor?</Heading>
    {open ? <>
      {(m.config?.capabilities?.rooms_v1 || roomMode) && <Segmented label="Kişileri ekleme yolu" items={['Ben gireyim', 'Oda kur']} value={roomMode ? 'Oda kur' : 'Ben gireyim'} disabled={disabled} onChange={value => {
        if (roomMode) room.leave();
        m.choosePeople(value === 'Oda kur' ? 'room' : 'typed');
      }} />}
      <Hint>{roomMode ? 'Bağlantıyı paylaşın; herkes kendi adını ve yerini ekler.' : 'Herkesin adını ve nereden geleceğini yazın.'}</Hint>
    </> : <LockedNote value={`${m.input.participants.length} kişi · varsayılan ulaşım: ${travelLabel(mode)}`} disabled={disabled} onEdit={onEdit} />}

    {roomMode ? <>
      <RoomHost m={m} room={room} />
      {open ? <><View style={styles.row}>{transport}</View>{transports}<Hint>Ulaşımını seçmeyen üyeler için kullanılır.</Hint>{noHours}</> : null}
    </> : <>
      {open ? <View style={styles.row}>
        <Stepper stacked label="Kişi sayısı" min={2} max={m.config?.max_participants || 8} value={m.input.participants.length} disabled={disabled}
          onChange={count => { m.change({ ...m.input, participants: Array.from({ length: count }, (_, i) => m.input.participants[i] || makeParticipants(count)[i]!) }); m.setParsed(m.parsed.slice(0, count)); }} />
        {transport}
      </View> : null}
      {open ? transports : null}
      {noHours}
      {m.input.participants.map((person, index) => {
        const wrong = (name: string) => problem?.field === `${name}-${index}` ? problem.message : undefined;
        return <Person key={index} person={person} number={index + 1} mode={mode} open={open} disabled={disabled} error={wrong('name')} inputRef={field(`name-${index}`)} onChange={patch => m.changePerson(index, patch)}>
          <PlaceField label={`${index + 1}. kişinin konumu`} placeholder="Yer adı, harita linki…" inputRef={field(`place-${index}`)} error={m.parsed[index]?.error || wrong('place')} value={person.place || person.value} picked={Boolean(person.place)} maxLength={2048} api={m.api}
            disabled={disabled || offline} editable={open && !disabled} onChangeText={value => m.changePerson(index, { value, place: '' })}
            onPick={open && m.config?.capabilities?.place_search_v1 ? place => m.changePerson(index, { value: `${place.lat},${place.lng}`, place: place.name, address: place.address }) : undefined}>
            {/* Only the first person can be the one holding this phone; others' points are typed or searched. */}
            {open && index === 0 && <IconButton label={locating ? 'Konum alınıyor' : `Konumumu ${person.label} için kullan`} icon={LocateFixed} loading={locating} disabled={disabled} onPress={onLocate} />}
          </PlaceField>
          {/* One line: the name in the field says which place, the address only confirms it. */}
          {person.place && person.address && person.address !== person.place ? <Hint lines={1}>{`Seçilen: ${person.address}`}</Hint> : null}
        </Person>;
      })}
      {problem?.field === 'people' ? <Wrong ref={field('people')}>{problem.message}</Wrong> : null}
      <Hint>Konumlar yalnızca bu arama için kullanılır ve en geç iki saatte sunucudan silinir.</Hint>
    </>}
    <Toggle label="Basamaksız erişim gerekli" helper={stepFreeRoom ? m.input.accessible ? 'Odadan bu ihtiyaç bildirildiği için açık.' : 'Odadan bu ihtiyaç bildirildi. Dikkate almak için yeniden arayın.' : "Google'da girişi doğrulanmış mekânlar, az yürüyüşlü rotalar."}
      value={Boolean(m.input.accessible)} disabled={disabled || !open || stepFreeRoom} onChange={accessible => {
        m.change({ ...m.input, accessible });
        const c = m.preferences.conditions;
        if (!accessible && c?.required_features.includes('accessible')) m.setPreferences({ ...m.preferences, conditions: { ...c, required_features: c.required_features.filter(id => id !== 'accessible') } });
      }} />
  </Section>;
}

/** Shows what is chosen and opens the choices below: one line instead of four buttons. */
function SelectButton({ label, value, open, disabled, onPress }: { label: string; value: string; open: boolean; disabled: boolean; onPress: () => void }) {
  const t = useTheme(), Arrow = open ? ChevronUp : ChevronDown;
  return <View style={{ gap: 4, flexGrow: 10, flexBasis: 150 }}><Label>{label}</Label>
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-valuetext={value} accessibilityState={{ expanded: open, disabled }} aria-expanded={open} aria-disabled={disabled} disabled={disabled} onPress={onPress}
      style={{ minHeight: 46, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: t.text, fontSize: 15 }}>{value}</Text><Arrow size={18} color={t.primary} />
    </Pressable>
  </View>;
}

/** Name and place of one person; how they travel and how much their way counts open only for them. */
function Person({ person, number, mode, open, disabled, error, inputRef, onChange, children }: { person: Participant; number: number; mode: TravelMode; open: boolean; disabled: boolean; error?: string;
  inputRef: ReturnType<StepProps['field']>; onChange: (patch: Partial<Participant>) => void; children: ReactNode }) {
  const t = useTheme(), [more, setMore] = useState(false);
  return <PersonBlock>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text aria-hidden style={{ color: t.accent, fontSize: 16, fontWeight: '700', minWidth: 14, textAlign: 'center' }}>{number}</Text>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 90 }}><Field bare label={`${number}. kişinin adı`} placeholder="Adı" inputRef={inputRef} error={error} value={person.label} maxLength={80} editable={open && !disabled} onChangeText={label => onChange({ label })} /></View>
      <MoreButton name={`${person.label} için ulaşım ve öncelik`} lines={[travelLabel(person.travel_mode || mode)!, weightLabel(person.delta_weight)]} open={more} onPress={() => setMore(!more)} />
    </View>
    {children}
    {more && <Opened style={{ gap: 8 }}>
      <Label>{`${person.label} ulaşımı`}</Label>
      <Segmented label={`${person.label} ulaşımı`} items={[DEFAULT, ...travelModes.map(x => x.label)]} disabled={disabled || !open} value={travelLabel(person.travel_mode) || DEFAULT}
        onChange={label => onChange({ travel_mode: travelModes.find(x => x.label === label)?.id || '' })} />
      <Stepper label={`${person.label} ağırlığı`} min={0.5} max={2} step={0.5} suffix="×" value={person.delta_weight} disabled={disabled} onChange={delta_weight => onChange({ delta_weight })} />
      <Hint>Ağırlığı yüksek kişiye yakın yerler öne çıkar.</Hint>
    </Opened>}
  </PersonBlock>;
}
