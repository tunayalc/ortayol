import { useEffect, useState, type Ref } from 'react';
import { AppState, Pressable, View, useWindowDimensions, type HostInstance } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { Hint, IconButton, Label, Segmented, Stepper, Text, Wrong, styles, useTheme } from './components';
import { Opened } from './reveal';
import { dayLabel, dayNames, dayTitle, defaultWindow, fitWindow, MAX_DAYS_AHEAD, stepChoices, toClock, toMinutes, weekDays, weekOf, windowLimits } from './timeWindow';
import type { TimeWindow } from './types';

/** Seven days on one line, more lines for large letters; the name of the day above its number, as in a calendar. */
function Days({ days, value, now, disabled, onChange }: { days: string[]; value: string; now: number; disabled: boolean; onChange: (date: string) => void }) {
  const t = useTheme(), { fontScale } = useWindowDimensions(), scale = fontScale > 1.2 ? fontScale : 1;
  return <View accessibilityRole="radiogroup" accessibilityLabel="Gün" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, opacity: disabled ? 0.5 : 1 }}>{days.map(date => {
    const chosen = date === value, [name, number] = dayNames(date, now), color = chosen ? t.accent : t.text;
    return <Pressable key={date} accessibilityRole="radio" accessibilityLabel={`Gün: ${dayLabel(date, now)}`} accessibilityState={{ checked: chosen, disabled }} aria-checked={chosen} aria-disabled={disabled} disabled={disabled} onPress={() => onChange(date)}
      style={{ flexGrow: 1, flexBasis: 44 * scale, maxWidth: 100 * scale, minHeight: 52, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: chosen ? t.tint : t.surface, borderColor: chosen ? t.primary : t.border }}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={{ color, fontSize: 13, lineHeight: 17 }}>{name}</Text><Text style={{ color, fontSize: 16, lineHeight: 20, fontWeight: chosen ? '700' : '500' }}>{number}</Text>
    </Pressable>;
  })}</View>;
}

/** Day and hours to compare. After a search only their values can change, and only where the server can rank the same places again. */
export function MeetingTimePicker({ value, onChange, disabled, searched, canRerank, cities, error, errorRef }: { value: TimeWindow | null; onChange: (value: TimeWindow | null) => void; disabled: boolean; searched: boolean; canRerank: boolean; cities: string[]; error?: string; errorRef: Ref<HostInstance> }) {
  const t = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const [week, setWeek] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 60_000);
    const sub = AppState.addEventListener('change', tick);
    return () => { clearInterval(timer); sub.remove(); };
  }, []);
  // A day or hour that passes while the form is open moves on, unless results already stand on it.
  useEffect(() => {
    if (!value || searched) return;
    const fitted = fitWindow(value, now);
    if (JSON.stringify(fitted) !== JSON.stringify(value)) onChange(fitted);
  }, [value, searched, now]);
  useEffect(() => { if (value) setWeek(weekOf(value.date, now)); }, [value?.date]);
  const change = (patch: Partial<TimeWindow>) => value && onChange(fitWindow({ ...value, ...patch }, Date.now()));
  const fixed = disabled || (searched && !canRerank);
  const limits = value && windowLimits(value, now);
  const onGrid = (n: number) => toClock(Math.floor(n / 30) * 30);
  return <View style={{ gap: 8 }}>
    <Label>Ne zaman?</Label>
    <Segmented label="Ne zaman?" items={['Saat fark etmez', 'Saat aralığı seç']} disabled={disabled || searched} value={value ? 'Saat aralığı seç' : 'Saat fark etmez'}
      onChange={choice => onChange(choice === 'Saat fark etmez' ? null : value || defaultWindow(Date.now()))} />
    {error ? <Wrong ref={errorRef}>{error}</Wrong> : null}
    {/* Said before the search: most people come by car, and for them no hour is compared. */}
    {value && !searched ? <Hint>{`Her mekân için bu aralıktaki en uygun saat önerilir. Saatler yalnızca toplu taşımayla gelenler için ve açık sefer verisi olan şehirlerde${cities.length ? ` (${cities.join(', ')})` : ''} karşılaştırılır.`}</Hint> : null}
    {searched && <Hint>{value && canRerank ? 'Günü ve saatleri değiştirebilirsiniz; aynı mekânlar yeniden sıralanır. Saat aralığını kapatmak yeni arama gerektirir.' : value ? 'Saat aralığını değiştirmek yeni arama gerektirir.' : 'Saat aralığı eklemek yeni arama gerektirir.'}</Hint>}
    {value && limits && <Opened style={{ gap: 8 }}>
      <View style={styles.between}>
        <View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>{dayTitle(value.date)}</Text></View>
        <View style={{ flexDirection: 'row' }}>
          <IconButton label="Önceki hafta" icon={ChevronLeft} disabled={fixed || week === 0} onPress={() => setWeek(week - 1)} />
          <IconButton label="Sonraki hafta" icon={ChevronRight} disabled={fixed || (week + 1) * 7 > MAX_DAYS_AHEAD} onPress={() => setWeek(week + 1)} />
        </View>
      </View>
      <Days days={weekDays(week, now)} value={value.date} now={now} disabled={fixed} onChange={date => change({ date })} />
      <View style={styles.row}>
        <Stepper stacked label="En erken" min={limits.startMin} max={limits.startMax} step={30} format={toClock} value={toMinutes(value.start)} disabled={fixed} onChange={n => change({ start: onGrid(n) })} />
        <Stepper stacked label="En geç" min={limits.endMin} max={limits.endMax} step={30} format={toClock} value={toMinutes(value.end)} disabled={fixed} onChange={n => change({ end: onGrid(n) })} />
      </View>
      <Label>Denenecek saatler</Label>
      <Segmented label="Denenecek saatler" items={stepChoices.map(([, label]) => label)} disabled={fixed} value={stepChoices.find(([minutes]) => minutes === value.step_minutes)?.[1] || ''}
        onChange={label => change({ step_minutes: stepChoices.find(([, item]) => item === label)![0] })} />
      {limits.full && value.step_minutes < 120 && <Hint>Bu sıklıkta aralık daha fazla genişlemez. Daha uzun bir aralık için saatleri seyrekleştirin.</Hint>}
    </Opened>}
  </View>;
}
