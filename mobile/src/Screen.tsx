import { memo, useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { styles } from './components';
import { RevealProvider, useReveal, type Reveal } from './reveal';

/** The scrolling part above the bars. It stays mounted while the other page is shown, so that nothing typed is lost.
 * A new `top` goes back to the beginning. `header` scrolls away with the page: for low screens, where a fixed one would take too much.
 * There a new page starts at its own heading, with the header one pull above; only the choice made in the header itself leaves it in view.
 * Must stand directly in the app's column: the keyboard is measured from there. */
export function Screen({ active, top, reveal: handle, header, children }: { active: boolean; top: string; reveal?: Ref<Reveal>; header?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { scroll, offset, reveal, props } = useReveal();
  const above = useRef(0);  // height of a header that scrolls
  useEffect(() => { scroll.current?.scrollTo({ y: above.current, animated: false }); }, [top]);
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [active]);
  useImperativeHandle(handle, () => reveal, [reveal]);
  // iOS keeps only the first line of a taller box above the keyboard; the rest would be typed unseen.
  useEffect(() => {
    if (Platform.OS !== 'ios' || !active) return;
    const shown = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => scroll.current?.getNativeScrollRef()?.measureInWindow((_left, start) =>
      TextInput.State.currentlyFocusedInput()?.measureInWindow((_x, y, _width, height) => {
        const by = Math.min(y + height + 12 - endCoordinates.screenY, y - start);  // on its side the box may not fit: its first line stays
        if (by > 0) scroll.current?.scrollTo({ y: offset.current + by });
      })));
    return () => shown.remove();
  }, [active]);
  // The field that is being typed into stays above the keyboard: iOS insets the list itself, Android needs less room for it.
  // The bars below stay where they are, under the keyboard, on both.
  return <KeyboardAvoidingView style={{ flex: 1, display: active ? 'flex' : 'none' }} behavior="padding" enabled={Platform.OS === 'android'} keyboardVerticalOffset={insets.top}>
    <RevealProvider value={reveal}>
      <ScrollView {...props} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: 20 }}>
        <View onLayout={event => { above.current = event.nativeEvent.layout.height; }}>{header}</View>
        <View style={[styles.column, { paddingHorizontal: 20 }]}>{children}</View>
      </ScrollView>
    </RevealProvider>
  </KeyboardAvoidingView>;
}

/** One of several pages in a Screen. All stay mounted; one that is out of sight is not drawn again, so that typing does not pay for the others. */
export const Page = memo(function Page({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <View style={{ display: shown ? 'flex' : 'none' }}>{children}</View>;
}, (before, after) => !before.shown && !after.shown);
