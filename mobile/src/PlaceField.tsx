import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Keyboard, Pressable, View, type TextInputInstance } from 'react-native';
import { MapPin, Search } from 'lucide-react-native';
import { Field, Hint, IconButton, Text, Wrong, useTheme } from './components';
import type { MobileApi } from './api';
import type { PlaceResult } from './types';

/** Where somebody starts: typed as it is, or searched by name ("Mogan Gölü") and picked from Google's matches. A `picked` name is
 * replaced as a whole, because typing into it would not move the place. Without `onPick` it is only a field; `children` are more buttons inside it. */
export function PlaceField({ label, placeholder, value, picked, maxLength, api, disabled, editable, error, inputRef, onChangeText, onPick, children }: { label: string; placeholder: string; value: string; picked?: boolean; maxLength: number; api: MobileApi; disabled: boolean; editable: boolean;
  error?: string; inputRef?: Ref<TextInputInstance>; onChangeText: (text: string) => void; onPick?: (place: PlaceResult) => void; children?: ReactNode }) {
  const t = useTheme();
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [working, setWorking] = useState(false), [notice, setNotice] = useState('');
  const turn = useRef(0), latest = useRef(value), asked = useRef<string | null>(null), closing = useRef(false);
  latest.current = value;
  // What was found or said belongs to the text it was asked for, whoever changed it; a late answer about it is dropped.
  useEffect(() => {
    if (closing.current || asked.current === value) return;
    turn.current++; asked.current = null; setResults(null); setNotice(''); setWorking(false);
  }, [value]);
  const canAsk = (text: string) => Boolean(onPick) && !disabled && text.trim().length >= 2 && !text.includes('://');
  const searchable = !working && canAsk(value);
  async function search() {
    if (!searchable) return;
    const mine = ++turn.current, current = () => mine === turn.current;
    setWorking(true); setNotice(''); setResults(null);
    // Under load iOS hands over the last letters only as the keyboard closes.
    closing.current = true; Keyboard.dismiss();
    await new Promise(done => setTimeout(done, 100));
    closing.current = false;
    const text = asked.current = latest.current;
    if (!canAsk(text)) { setWorking(false); return; }
    try {
      await api.connect();
      const found = await api.searchPlaces(text);
      if (!current()) return;
      setResults(found);
      if (!found.length) setNotice('Sonuç bulunamadı. Daha ayrıntılı yazmayı deneyin (ör. "Mogan Gölü, Gölbaşı").');
    } catch (e) { if (current()) setNotice(e instanceof Error ? e.message : 'Yer arama tamamlanamadı.'); }
    finally { if (current()) setWorking(false); }
  }
  const title = (place: PlaceResult) => place.address && place.address !== place.name ? `${place.name}, ${place.address}` : place.name;
  return <View style={{ gap: 6 }}>
    <Field bare label={label} placeholder={placeholder} inputRef={inputRef} error={error} value={value} selectTextOnFocus={picked} autoCapitalize="none" maxLength={maxLength} editable={editable} returnKeyType="search"
      onSubmitEditing={() => void search()} onChangeText={onChangeText}>
      {onPick ? <IconButton label="Yer adıyla ara" icon={Search} loading={working} disabled={!searchable && !working} onPress={() => void search()} /> : null}
      {children}
    </Field>
    {results?.map((place, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={title(place)} onPress={() => { setResults(null); onPick?.(place); }}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, backgroundColor: t.surface }}>
      <MapPin size={18} color={t.accent} /><Text style={{ flex: 1, color: t.text, fontSize: 14, lineHeight: 20 }}>{title(place)}</Text>
    </Pressable>)}
    {results?.length ? <Hint>Google Maps</Hint> : null}
    {notice ? <Wrong>{notice}</Wrong> : null}
  </View>;
}
