import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ShieldCheck, X } from 'lucide-react-native';
import { Heading, IconButton, useFlat, useTheme } from './components';
import { useAway, useFade } from './platform';
import { RevealProvider, useReveal } from './reveal';

/** Hides what is on screen from the app switcher. A sheet lies above the page, so it needs its own. */
export function PrivacyCover() {
  const t = useTheme();
  return useAway() ? <View accessibilityLabel="Ortayol gizlilik ekranı" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: t.background, alignItems: 'center', justifyContent: 'center' }}>
    <ShieldCheck size={40} color={t.primary} /><Heading>Ortayol</Heading>
  </View> : null;
}

/** A page over the page: its own scroll, a close button that never scrolls away, `footer` always in reach.
 * On a phone it rises from the bottom over nearly the full height; where there is room it stands in the middle.
 * It gets shorter for the keyboard by itself: Android does not resize the window of a dialog that reaches the screen's edges. */
export function Sheet({ visible, title, note, onClose, footer, children }: { visible: boolean; title: string; note?: ReactNode; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  const t = useTheme(), fade = useFade(), insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const roomy = width >= 700 && height >= 700, { reveal, props } = useReveal();
  return <Modal visible={visible} transparent animationType={fade} onRequestClose={onClose}>
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: t.overlay }}><View style={{ flex: 1, justifyContent: roomy ? 'center' : 'flex-end', paddingTop: insets.top + 12, paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: roomy ? insets.bottom + 12 : 0 }}>
      <Pressable accessible={false} focusable={false} onPress={onClose} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }} />
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={{ flex: roomy ? undefined : 1, height: roomy ? '80%' : undefined, width: '100%', maxWidth: roomy ? 620 : 760, alignSelf: 'center', overflow: 'hidden',
        backgroundColor: t.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderBottomLeftRadius: roomy ? 16 : 0, borderBottomRightRadius: roomy ? 16 : 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          <View style={{ flex: 1 }}><Heading>{title}</Heading>{note}</View>
          <IconButton label="Kapat" icon={X} onPress={onClose} />
        </View>
        <RevealProvider value={reveal}>
          <ScrollView {...props} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: footer ? 16 : insets.bottom + 24, gap: 12 }}>{children}</ScrollView>
        </RevealProvider>
        {footer ? <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: (roomy ? 0 : insets.bottom) + 10, gap: 8, borderTopWidth: 1, borderTopColor: t.divider }}>{footer}</View> : null}
        <PrivacyCover />
      </View>
    </View></KeyboardAvoidingView>
  </Modal>;
}

/** A question or a few words, only as tall as its text. A long text scrolls; the title and the buttons in `footer` stay in reach. */
export function Dialog({ visible, title, note, close = 'Kapat', onClose, footer, children }: { visible: boolean; title: string; note?: ReactNode; close?: string; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  const t = useTheme(), fade = useFade(), wide = useFlat();
  return <Modal visible={visible} transparent animationType={fade} onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: t.overlay, justifyContent: 'center', padding: 16 }}>
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={{ backgroundColor: t.surface, borderRadius: 14, width: '100%', maxWidth: wide ? 640 : 480, alignSelf: 'center', maxHeight: '100%', paddingVertical: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 8 }}>
          <View style={{ flex: 1 }}><Heading>{title}</Heading>{note}</View><IconButton label={close} icon={X} onPress={onClose} />
        </View>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 10, gap: 14 }}>{children}</ScrollView>
        {footer ? <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 6, gap: 8 }}>{footer}</View> : null}
      </View>
    </SafeAreaView>
  </Modal>;
}
