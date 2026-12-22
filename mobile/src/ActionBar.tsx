import type { ReactNode } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, CheckCheck, MapPin, RefreshCw, X } from 'lucide-react-native';
import { Button, IconButton, Notice, Text, styles, useFlat, useTheme } from './components';
import { neverMatches } from './conditions';
import type { ballotAction } from './RoomHost';
import { mainAction, stageIndex, stages, stepReady, steps, stepValue, type Step, type StepState } from './steps';
import type { Progress } from './search';
import type { Meeting } from './useMeeting';

export type BarNote = { text: string; error?: boolean; onClose?: () => void };

/** Fixed under the page, over the full width of the screen. On a phone on its side the steps and the main button share one line. */
export function Bars({ children }: { children: ReactNode }) {
  const t = useTheme(), insets = useSafeAreaInsets(), flat = useFlat();
  return <View style={{ backgroundColor: t.surface, borderTopWidth: flat ? 1 : 0, borderTopColor: t.divider, paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }}>
    <View style={flat ? [styles.column, { flexDirection: 'row-reverse', alignItems: 'center' }] : null}>{children}</View>
  </View>;
}

/** What went wrong or was done, and the next step. It is never scrolled away and never covers the page. */
export function ActionBar({ notes, children }: { notes: BarNote[]; children?: ReactNode }) {
  const t = useTheme(), { height } = useWindowDimensions(), flat = useFlat();
  if (!notes.length && !children) return null;
  return <View style={flat ? { flex: 1 } : { borderTopWidth: 1, borderTopColor: t.divider }}>
    <View style={[styles.column, { paddingHorizontal: 20, paddingVertical: flat ? 4 : 8, gap: 8 }]}>
      {/* Long messages in large letters scroll by themselves, so that the page above keeps its room. */}
      {notes.length ? <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.3 }} contentContainerStyle={{ gap: 6 }}>{notes.map((note, i) => <View key={i} style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}><Notice error={note.error}>{note.text}</Notice></View>
        {note.onClose ? <IconButton label="Mesajı kapat" icon={X} onPress={note.onClose} /> : null}
      </View>)}</ScrollView> : null}
      {children}
    </View>
  </View>;
}

function SearchProgress({ stage, text }: { stage: Progress; text: string }) {
  const t = useTheme(), now = stageIndex[stage];
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={text} accessibilityLiveRegion="polite" aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={now + 1}
    style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
    {stages.map((name, i) => <View key={name} style={{ flex: 1, gap: 6 }}>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: i <= now ? t.primary : t.divider }} />
      <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={{ fontSize: 13, lineHeight: 18, textAlign: 'center', color: i === now ? t.text : t.secondary, fontWeight: i === now ? '700' : '400' }}>{name}</Text>
    </View>)}
  </View>;
}

/** The main button of the four steps, or how far a running search is. `ready`: in a room, enough people have added their place. */
export function SearchBar({ m, step, notes, offline, disabled, changed, ready, ballot, onNext, onStep, onSearch }: { m: Meeting; step: Step; notes: BarNote[]; offline: boolean; disabled: boolean; changed: boolean; ready: boolean;
  ballot: ReturnType<typeof ballotAction>; onNext: () => void; onStep: (step: Step) => void; onSearch: (again: boolean) => void }) {
  const { width } = useWindowDimensions(), narrow = (useFlat() ? width / 2 : width) < 350;
  if (m.stage) return <ActionBar notes={notes}><SearchProgress stage={m.stage} text={m.busy} /></ActionBar>;
  const action = mainAction(step, { connected: Boolean(m.config), results: Boolean(m.results), outdated: m.outdated, changed });
  if (m.busy && (action !== 'next' || m.hasScenario)) return <ActionBar notes={notes}><Button label={m.busy} loading onPress={() => {}} /></ActionBar>;
  // An open suggestion is the next thing to decide here: a search beside it would leave the wish out without a word.
  if (step === 'priorities' && m.suggestion) return <ActionBar notes={notes}><View style={{ flexDirection: 'row', gap: 8 }}>
    <Button label="Vazgeç" tone="secondary" onPress={() => m.setSuggestion(null)} disabled={disabled} />
    <View style={{ flex: 1 }}><Button label="Bu tercihleri uygula" icon={narrow ? undefined : CheckCheck} onPress={() => void m.applySuggestion()} disabled={disabled || Boolean(m.suggestion.questions?.length)} /></View>
  </View></ActionBar>;
  if (action === null) return <ActionBar notes={notes}>{ballot ? <Button label={ballot.label} disabled={ballot.disabled} onPress={ballot.onPress} /> : null}</ActionBar>;
  if (action === 'connect') return <ActionBar notes={[...notes, { text: 'Sunucuyla bağlantı yok. Bağlantı kurulunca arama yapabilirsiniz.' }]}>
    <Button label="Yeniden bağlan" icon={RefreshCw} onPress={() => void m.refresh()} disabled={disabled || offline} /></ActionBar>;
  if (action === 'next') return <ActionBar notes={notes}><Button label="Devam" onPress={onNext} /></ActionBar>;
  // Told where the limit is set, not only on the next page.
  if (action === 'show') return m.results?.recommendations.length ? <ActionBar notes={notes}><Button label="Önerileri gör" onPress={() => onStep('results')} /></ActionBar>
    : <ActionBar notes={[...notes, { text: 'Bu ayarlarla öneri kalmıyor.' }]}><Button label="Nedenini gör" onPress={() => onStep('results')} /></ActionBar>;

  const capacity = m.config!.google_search_capacity?.resolved_coordinates?.[String(m.input.participants.length)];
  const blocked = !m.routesReady && (!m.config!.google_available || (!m.hasScenario && capacity?.available === false));
  const hopeless = neverMatches(m.preferences.conditions);
  const reasons = [blocked ? capacity?.reason || m.config!.google_unavailable_reason || 'Mekân araması şu anda kullanılamıyor.' : null, hopeless].filter(text => text !== null);
  const label = action === 'again' ? 'Güncel bilgilerle yeniden ara' : m.results ? 'Sonuçları güncelle' : m.hasScenario ? 'Eksik adımları tamamla' : 'Buluşma yeri bul';
  return <ActionBar notes={[...notes, ...reasons.map(text => ({ text, error: true }))]}>
    {hopeless ? <Button label="Kesin koşulları kaldır" tone="secondary" disabled={disabled} onPress={() => m.setPreferences({ ...m.preferences, conditions: undefined })} /> : null}
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {step === 'people' && !m.results ? <Button label="Öncelikler" tone="secondary" onPress={() => onStep('priorities')} /> : null}
      <View style={{ flex: 1 }}><Button label={label} icon={narrow ? undefined : MapPin} tone={ready ? 'primary' : 'secondary'} onPress={() => onSearch(action === 'again')} disabled={disabled || offline || blocked || m.ranking || (action === 'again' && !ready)} /></View>
    </View>
  </ActionBar>;
}

/** The four steps, always there and open in any order. */
export function StepBar({ step, state, onChange }: { step: Step; state: StepState; onChange: (step: Step) => void }) {
  const t = useTheme(), { width } = useWindowDimensions(), flat = useFlat();
  return <View style={flat ? { flex: 1 } : { borderTopWidth: 1, borderTopColor: t.divider }}>
    <View accessibilityRole="tablist" style={[styles.column, { flexDirection: 'row' }]}>
      {steps.map(({ id, label }, i) => {
        const chosen = id === step, ready = stepReady(id, state), value = stepValue(id, state);
        return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} aria-valuetext={[ready ? 'Hazır' : 'Eksik', value].filter(Boolean).join(', ')} accessibilityState={{ selected: chosen }} aria-selected={chosen} onPress={() => onChange(id)}
          style={{ flex: 1, minHeight: flat ? 52 : 60, paddingVertical: flat ? 4 : 7, paddingHorizontal: 2, gap: flat ? 1 : 3, alignItems: 'center', justifyContent: 'center', borderTopWidth: 2, borderTopColor: chosen ? t.primary : 'transparent' }}>
          <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', borderColor: chosen || ready ? t.primary : t.border, backgroundColor: chosen ? t.primary : ready ? t.tint : t.surface }}>
            {ready ? <Check size={14} strokeWidth={3} color={chosen ? t.onPrimary : t.accent} /> : <Text maxFontSizeMultiplier={1.2} style={{ fontSize: 13, fontWeight: '700', color: chosen ? t.onPrimary : t.secondary }}>{i + 1}</Text>}
          </View>
          {/* Two lines for large letters; at the normal size every name fits on one. */}
          <Text numberOfLines={2} maxFontSizeMultiplier={1.4} adjustsFontSizeToFit style={{ color: chosen ? t.primary : t.secondary, fontWeight: chosen ? '600' : '400', fontSize: 13, textAlign: 'center' }}>{label}</Text>
          {width >= 700 && !flat ? <Text numberOfLines={1} style={{ color: t.secondary, fontSize: 13 }}>{value || ' '}</Text> : null}
        </Pressable>;
      })}
    </View>
  </View>;
}
