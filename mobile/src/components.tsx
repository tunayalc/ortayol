import { createContext, useContext, useRef, useState, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, StyleSheet, Switch, Text as NativeText, TextInput, View, useWindowDimensions, type HostInstance, type TextInputInstance, type TextInputProps, type TextProps } from 'react-native';
import Slider from '@react-native-community/slider';
import { Check, ChevronDown, ChevronUp, CircleAlert, Minus, Plus, type LucideIcon } from 'lucide-react-native';
import { announce } from './platform';
import { Opened } from './reveal';
import { light, type Theme } from './theme';

export const ThemeContext = createContext<Theme>(light);
export const useTheme = () => useContext(ThemeContext);
/** A phone on its side: little height, and room for two things on one line. */
export const useFlat = () => { const { width, height } = useWindowDimensions(); return height < 500 && width >= 560; };
/** Letters so large that two things on one line squeeze each other. */
export const useLargeText = () => useWindowDimensions().fontScale > 1.2;
const fontFamily = Platform.select({ ios: 'Helvetica Neue', android: 'sans-serif', default: 'Helvetica Neue, Arial, sans-serif' });

export function Text({ style, ...props }: TextProps & { ref?: Ref<HostInstance> }) {
  return <NativeText {...props} style={[{ fontFamily, letterSpacing: 0 }, style]} />;
}

export function Label({ children, secondary = false }: { children: ReactNode; secondary?: boolean }) {
  const t = useTheme();
  return <Text style={{ color: secondary ? t.secondary : t.text, fontSize: 14, lineHeight: 20 }}>{children}</Text>;
}
/** The smallest text of the app: what one may read, never what one must do. */
export function Hint({ children, lines }: { children: ReactNode; lines?: number }) {
  const t = useTheme();
  return <Text numberOfLines={lines} style={{ color: t.secondary, fontSize: 13, lineHeight: 18 }}>{children}</Text>;
}
export function Heading({ children, small = false, ref }: { children: ReactNode; small?: boolean; ref?: Ref<HostInstance> }) {
  const t = useTheme();
  return <Text ref={ref} accessibilityRole="header" style={{ fontSize: small ? 16 : 21, lineHeight: small ? 22 : 28, fontWeight: small ? '600' : '500', color: t.text }}>{children}</Text>;
}
export function Section({ children }: { children: ReactNode }) {
  return <View style={{ paddingTop: 16, gap: 12 }}>{children}</View>;
}
/** The one kind of box on a page; nothing inside it is boxed again. */
export function Card({ children, gap = 12 }: { children: ReactNode; gap?: number }) {
  const t = useTheme();
  return <View style={{ padding: 14, gap, borderRadius: 12, backgroundColor: t.accentTint }}>{children}</View>;
}
/** `text`: shorter words on the button where the full `label`, which is always read out, would repeat its surroundings. */
export function Button({ label, text = label, icon: Icon, onPress, disabled, tone = 'primary', loading = false }: {
  label: string; text?: string; icon?: LucideIcon; onPress: () => void; disabled?: boolean; tone?: 'primary' | 'secondary' | 'danger' | 'plain'; loading?: boolean;
}) {
  const t = useTheme();
  const color = tone === 'primary' ? t.onPrimary : tone === 'danger' ? t.error : t.primary;
  const border = tone === 'primary' ? t.primary : tone === 'danger' ? t.error : tone === 'plain' ? 'transparent' : t.border;
  // Typing is over when a button is pressed: an open keyboard would cover what it brings.
  const press = () => { Keyboard.dismiss(); onPress(); };
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled || loading, busy: loading }} aria-disabled={!!disabled || loading} aria-busy={loading}
    disabled={disabled || loading} onPress={press} style={({ pressed }) => ({ ...styles.button, borderWidth: 1, borderColor: border, backgroundColor: tone === 'primary' ? t.primary : tone === 'danger' ? t.errorTint : pressed ? t.tint : tone === 'plain' ? 'transparent' : t.surface, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 })}>
    {loading ? <ActivityIndicator color={color} /> : Icon ? <Icon size={19} color={color} /> : null}
    <Text style={{ fontSize: 15, fontWeight: '500', color, flexShrink: 1, textAlign: 'center' }}>{text}</Text>
  </Pressable>;
}
export function IconButton({ label, icon: Icon, onPress, disabled, loading = false }: { label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean; loading?: boolean }) {
  const t = useTheme();
  return <Pressable accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ disabled: !!disabled, busy: loading }} aria-disabled={!!disabled} aria-busy={loading} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? t.tint : 'transparent', opacity: disabled ? 0.4 : 1 })}>
    {loading ? <ActivityIndicator color={t.primary} /> : <Icon color={t.primary} size={21} strokeWidth={1.75} />}
  </Pressable>;
}
/** `label` is always read out. `bare` leaves it off the screen where the place of the field says it already; `children` are icon buttons inside the field.
 * Under load iOS can keep a typed letter to itself (no change event), so the text left in the field is checked when typing ends. */
export function Field({ label, bare = false, error, inputRef, children, onChangeText, onEndEditing, style, ...props }: TextInputProps & { label: string; bare?: boolean; error?: string; inputRef?: Ref<TextInputInstance>; children?: ReactNode }) {
  const t = useTheme(), reported = useRef<string | null>(null);
  const [focused, setFocused] = useState(false);
  const change = (text: string) => { reported.current = text; onChangeText?.(text); };
  return <View style={{ gap: 6, flexGrow: 1, minWidth: 0 }}>
    {bare ? null : <Label>{label}</Label>}
    <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 10, borderWidth: 1, backgroundColor: t.surface, borderColor: error ? t.error : focused ? t.primary : t.border }}>
      <TextInput ref={inputRef} accessibilityLabel={label} aria-invalid={Boolean(error)} autoCorrect={false} placeholderTextColor={t.secondary} {...props} onChangeText={change}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onEndEditing={e => { const { text } = e.nativeEvent; if (text !== props.value && text !== reported.current) change(text); onEndEditing?.(e); }}
        style={[styles.input, bare && { minHeight: 42 }, { color: t.text, opacity: props.editable === false ? 0.65 : 1 }, style]} />
      {children}
    </View>
    {error ? <Wrong>{error}</Wrong> : null}
  </View>;
}
/** What is wrong, right beside what it is about. */
export function Wrong({ children, ref }: { children: ReactNode; ref?: Ref<HostInstance> }) {
  const t = useTheme();
  return <Text ref={ref} accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: t.error, fontSize: 14, lineHeight: 20 }}>{children}</Text>;
}
/** Something to know, in neutral grey. Only what went wrong has the colour and the sign of an error. */
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const t = useTheme();
  return <View accessibilityRole={error ? 'alert' : 'text'} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', gap: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: error ? t.errorTint : t.accentTint }}>
    {error ? <CircleAlert size={18} color={t.error} style={{ marginTop: 1 }} /> : null}
    <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, color: error ? t.error : t.secondary }}>{children}</Text>
  </View>;
}
/** A closed row that opens in place. `summary` says what is inside, so that opening it is a choice and not a search. */
export function Fold({ title, summary, icon: Icon, children, open, onToggle }: { title: string; summary?: string; icon?: LucideIcon; children: ReactNode; open?: boolean; onToggle?: (open: boolean) => void }) {
  const t = useTheme();
  const [own, setOwn] = useState(false);
  const shown = open ?? own, Arrow = shown ? ChevronUp : ChevronDown;
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={title} aria-valuetext={summary} accessibilityState={{ expanded: shown }} aria-expanded={shown} onPress={() => (onToggle || setOwn)(!shown)}
      style={{ minHeight: 48, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {Icon ? <Icon size={20} color={t.accent} /> : null}
      <View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{title}</Text>{summary ? <Hint>{summary}</Hint> : null}</View>
      <Arrow size={20} color={t.secondary} />
    </Pressable>
    {shown ? <Opened style={{ gap: 12, paddingTop: 6, paddingBottom: 10 }}>{children}</Opened> : null}
  </View>;
}
/** The chosen one is tinted, not filled: the full colour belongs to the one main button of a screen. */
const chosenStyle = (t: Theme, chosen: boolean) => ({ backgroundColor: chosen ? t.tint : t.surface, borderColor: chosen ? t.primary : t.border });
/** `label` names the group: it is read with every choice, because "Önemli" alone does not say what is important. */
export function Segmented({ label, items, value, onChange, disabled, hints }: { label?: string; items: string[]; value: string; onChange: (value: string) => void; disabled?: boolean; hints?: string[] }) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const scale = Math.max(1, fontScale), base = (items.length > 4 || items.some(item => item.length > 10) ? 104 : 80) * scale;
  // Four choices that do not fit side by side stand two by two, instead of shrinking "Toplu taşıma" or leaving one alone.
  const pairs = items.length === 4 && (Boolean(hints) ? 4 * 170 : 4 * base + 12) > width - 40;
  const itemWidth = pairs ? '48%' as const : Math.min(base, Math.min(width, 760) - 40);
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: hints ? 8 : 4, opacity: disabled ? 0.5 : 1 }} accessibilityRole="radiogroup" accessibilityLabel={label}>{items.map((item, i) => <Pressable key={item}
    accessibilityRole="radio" accessibilityLabel={label ? `${label}: ${item}` : item} aria-valuetext={hints?.[i]} accessibilityState={{ checked: item === value, disabled: !!disabled }} aria-checked={item === value} aria-disabled={!!disabled} disabled={disabled} onPress={() => onChange(item)}
    style={{ flexGrow: 1, flexBasis: itemWidth, minWidth: itemWidth, minHeight: hints ? 60 : 44, borderRadius: 10, borderWidth: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 4, gap: 2, ...chosenStyle(t, item === value) }}>
    <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.85} style={{ color: item === value ? t.accent : t.text, textAlign: 'center', fontSize: hints ? 15 : 14, fontWeight: item === value || hints ? '600' : '400' }}>{item}</Text>
    {hints ? <Text style={{ color: t.secondary, textAlign: 'center', fontSize: 13, lineHeight: 17 }}>{hints[i]}</Text> : null}
  </Pressable>)}</View>;
}
/** One of several that can be on together. */
export function Chip({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const t = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled: !!disabled }} aria-checked={checked} aria-disabled={!!disabled} disabled={disabled} onPress={() => onChange(!checked)}
    style={{ minHeight: 44, maxWidth: '100%', borderRadius: 22, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 4, opacity: disabled ? 0.5 : 1, ...chosenStyle(t, checked) }}>
    {checked ? <Check size={16} color={t.accent} /> : null}
    <Text style={{ color: checked ? t.accent : t.text, fontSize: 14, fontWeight: checked ? '600' : '400', flexShrink: 1 }}>{label}</Text>
  </Pressable>;
}
export function WeightSlider({ label, value, onChange, disabled, suffix = '' }: { label: string; value: number; onChange: (n: number) => void; disabled?: boolean; suffix?: string }) {
  const t = useTheme();
  return <View style={{ gap: 2 }}><View style={styles.between}><Label>{label}</Label><Text style={{ color: t.primary, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{Math.round(value)}{suffix}</Text></View>
    <Slider accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: value, text: `${Math.round(value)} ağırlık` }} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${Math.round(value)} ağırlık`} minimumValue={0} maximumValue={100} step={1}
      value={value} onValueChange={onChange} disabled={disabled} minimumTrackTintColor={t.primary} maximumTrackTintColor={t.border} thumbTintColor={t.primary} style={{ height: 44, width: '100%' }} />
  </View>;
}
/** `title`: the text on screen where the full `label`, which is always read out, would repeat its surroundings. `stacked`: the title above, for two side by side. */
export function Stepper({ label, title = label, value, onChange, min, max, step = 1, disabled, suffix = '', format, stacked = false }: { label: string; title?: string; value: number; onChange: (n: number) => void; min: number; max: number; step?: number; disabled?: boolean; suffix?: string; format?: (n: number) => string; stacked?: boolean }) {
  const t = useTheme();
  const spoken = (n: number) => `${label}: ${format ? format(n) : `${n}${suffix}`}`;
  const set = (n: number) => { onChange(n); announce(spoken(n)); };
  return <View style={stacked ? { gap: 4, flexGrow: 1 } : styles.between}><View style={stacked ? null : { flex: 1 }}><Label>{title}</Label></View>
    <View style={[{ flexDirection: 'row', alignItems: 'center' }, stacked && { alignSelf: 'flex-start', borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
      <IconButton label={`${label}: azalt`} icon={Minus} onPress={() => set(Math.max(min, value - step))} disabled={disabled || value <= min} />
      <Text accessibilityLabel={spoken(value)} accessibilityLiveRegion="polite" numberOfLines={1} style={{ minWidth: 49, textAlign: 'center', fontSize: 16, color: t.text, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{format ? format(value) : `${value.toLocaleString('tr-TR')}${suffix}`}</Text>
      <IconButton label={`${label}: artır`} icon={Plus} onPress={() => set(Math.min(max, value + step))} disabled={disabled || value >= max} />
    </View></View>;
}
export function Consent({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const t = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled: !!disabled }} aria-checked={checked} aria-disabled={!!disabled} disabled={disabled} onPress={() => onChange(!checked)} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 44, paddingVertical: 8 }}>
    <View style={{ marginTop: -1.5, height: 24, width: 24, borderRadius: 4, borderWidth: 1, borderColor: t.primary, backgroundColor: checked ? t.primary : t.surface, alignItems: 'center', justifyContent: 'center' }}>{checked ? <Check size={18} color={t.onPrimary} /> : null}</View>
    <Text style={{ flex: 1, color: t.secondary, fontSize: 14, lineHeight: 21 }}>{label}</Text>
  </Pressable>;
}
export function Toggle({ label, helper, value, onChange, disabled }: { label: string; helper?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const t = useTheme();
  return <View style={[styles.between, { minHeight: 44 }]}><View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 15, lineHeight: 20, fontWeight: helper ? '600' : '400' }}>{label}</Text>{helper ? <Hint>{helper}</Hint> : null}</View>
    <Switch accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled} trackColor={{ true: t.primary, false: t.border }} /></View>;
}
export const styles = StyleSheet.create({
  column: { width: '100%', maxWidth: 760, alignSelf: 'center' },  // the readable width on tablets
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { minHeight: 48, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  input: { flex: 1, minWidth: 0, minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontFamily, letterSpacing: 0 },
});
