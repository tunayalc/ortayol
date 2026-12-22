import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { Text, useTheme } from './components';

/** A small text button that opens the rarely used part of one person. `name` is read out, `lines` stand on it. */
export function MoreButton({ name, lines, open, onPress }: { name: string; lines: string[]; open: boolean; onPress: () => void }) {
  const t = useTheme(), Arrow = open ? ChevronUp : ChevronDown;
  return <Pressable accessibilityRole="button" accessibilityLabel={name} aria-valuetext={lines.join(', ')} accessibilityState={{ expanded: open }} aria-expanded={open} onPress={onPress}
    style={{ minHeight: 44, minWidth: 44, flexShrink: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, paddingLeft: 6 }}>
    <View style={{ alignItems: 'flex-end', flexShrink: 1 }}>{lines.map((line, i) => <Text key={line} style={{ color: i ? t.secondary : t.primary, fontWeight: i ? '400' : '600', fontSize: 13, lineHeight: 17 }}>{line}</Text>)}</View>
    <Arrow size={17} color={t.primary} />
  </Pressable>;
}

/** One person: a tinted block, the only box on the page. */
export function PersonBlock({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={{ padding: 10, gap: 8, borderRadius: 12, backgroundColor: t.accentTint }}>{children}</View>;
}
