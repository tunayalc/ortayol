import { useState, type Ref } from 'react';
import { Pressable, View, useWindowDimensions, type HostInstance } from 'react-native';
import { ChevronRight, PencilLine } from 'lucide-react-native';
import { Button, Card, Chip, Field, Heading, Hint, Label, Section, Text, useTheme } from './components';
import { categoryNames, MAX_CATEGORIES } from './catalog';
import type { Target } from './reveal';
import { Sheet } from './Sheet';
import { findVenues, venueChips, type Problem } from './steps';
import { MeetingTimePicker } from './TimePicker';
import type { Meeting } from './useMeeting';

/** What every step gets: its heading for the screen reader, its fields for a mistake that has to be shown. */
export type StepProps = { m: Meeting; disabled: boolean; heading: Ref<HostInstance>; problem: Problem | null; field: (name: string) => (target: Target | null) => void };

/** What a finished search was made with, in one line instead of its locked fields; one button opens them again. */
export function LockedNote({ value, disabled, onEdit }: { value: string; disabled: boolean; onEdit: () => void }) {
  return <Card gap={2}><Label>{value}</Label><Hint>Yapılan aramaya ait olduğu için kilitli. Değiştirirseniz girdikleriniz silinmez.</Hint>
    <View style={{ alignSelf: 'flex-start', marginLeft: -14 }}><Button label="Düzenle ve yeniden ara" icon={PencilLine} tone="plain" disabled={disabled} onPress={onEdit} /></View></Card>;
}

export function PlaceStep({ m, disabled, heading, problem, field, onEdit }: StepProps & { onEdit: () => void }) {
  const wrong = (name: string) => problem?.field === name ? problem.message : undefined;
  const types = m.input.categories?.length ? m.input.categories : [m.input.category];
  return <Section>
    <Heading ref={heading}>Nerede, ne yapacaksınız?</Heading>
    {m.locked ? <LockedNote value={[m.input.city.trim(), types.map(id => categoryNames[id]).join(', ')].join(' · ')} disabled={disabled} onEdit={onEdit} /> : <>
      <Field label="Şehir" inputRef={field('city')} error={wrong('city')} value={m.input.city} maxLength={80} editable={!disabled} onChangeText={city => m.change({ ...m.input, city })} />
      <VenueTypes selected={types} disabled={disabled} onChange={ids => m.change({ ...m.input, category: ids[0]!, categories: ids })} />
    </>}
    {(m.config?.capabilities?.time_window_v1 || m.input.timeWindow) && <MeetingTimePicker value={m.input.timeWindow || null} disabled={disabled} searched={m.locked} canRerank={m.canRerankTime} error={wrong('time')} errorRef={field('time')}
      cities={Object.values(m.config?.transit_cities || {}).filter(city => city.available).map(city => city.name)} onChange={timeWindow => m.change(current => ({ ...current, timeWindow }))} />}
  </Section>;
}

/** Two lines of types on the page, all of them in a sheet: the page itself never grows. */
function VenueTypes({ selected, onChange, disabled }: { selected: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const t = useTheme(), { width, fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const { shown, rest } = venueChips(selected, Math.min(width, 760) - 40, fontScale);
  const chip = (id: string) => {
    const checked = selected.includes(id);
    return <Chip key={id} label={categoryNames[id] || id} checked={checked} disabled={disabled || (!checked && selected.length >= MAX_CATEGORIES)}
      onChange={on => onChange(on ? [...selected, id] : selected.length > 1 ? selected.filter(other => other !== id) : selected)} />;
  };
  const found = findVenues(query), groups = [...new Set(found.map(c => c.group))];
  const close = () => { setOpen(false); setQuery(''); };
  return <View style={{ gap: 8 }}>
    <Label>{`Mekân veya etkinlik türü (${selected.length}/${MAX_CATEGORIES})`}</Label>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{shown.map(chip)}
      <Pressable accessibilityRole="button" accessibilityLabel="Tüm türler" aria-disabled={disabled} accessibilityState={{ disabled }} disabled={disabled} onPress={() => setOpen(true)} style={{ minHeight: 44, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', opacity: disabled ? 0.5 : 1 }}>
        <Text style={{ color: t.primary, fontSize: 14, fontWeight: '600' }}>{rest ? `Tüm türler (+${rest})` : 'Tüm türler'}</Text><ChevronRight size={18} color={t.primary} />
      </Pressable>
    </View>
    <Sheet visible={open} title="Mekân veya etkinlik türü" note={<Hint>{`${selected.length}/${MAX_CATEGORIES} seçildi`}</Hint>} onClose={close} footer={<Button label="Tamam" onPress={close} />}>
      <Field bare label="Türlerde ara" placeholder="Türlerde ara" value={query} maxLength={40} returnKeyType="search" onChangeText={setQuery} />
      {groups.map(group => <View key={group} style={{ gap: 8, paddingTop: 4 }}><Heading small>{group}</Heading>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{found.filter(c => c.group === group).map(c => chip(c.id))}</View></View>)}
      {found.length ? null : <Label secondary>Bu aramaya uyan tür yok.</Label>}
    </Sheet>
  </View>;
}
