import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Keyboard, View, type HostInstance, type LayoutChangeEvent, type ScrollViewInstance, type StyleProp, type TextInputInstance, type ViewStyle } from 'react-native';
import { announce, readFrom } from './platform';

// Nothing that a tap or a mistake is about may stay outside the visible part of a page.

export type Target = HostInstance | TextInputInstance;
/** Brings something into view. A field goes near the top, where the keyboard cannot cover it;
 * a part that has just `opened` moves the page only as far as needed to see all of it. */
export type Reveal = (target: Target, opened?: boolean) => void;
const ABOVE = 110;  // room for what stands above: the name of the field, the row that was tapped

const RevealContext = createContext<Reveal>(() => {});
export const RevealProvider = RevealContext.Provider;

/** For a page that scrolls: `props` belong on its ScrollView. */
export function useReveal() {
  const scroll = useRef<ScrollViewInstance>(null), offset = useRef(0), view = useRef(0);
  const reveal = useCallback<Reveal>((target, opened = false) => {
    const content = scroll.current?.getInnerViewRef();
    if (content) target.measureLayout(content, (_x, y, _width, height) => {
      if (!height) return;  // on a page that is not shown
      const top = Math.max(0, y - ABOVE);
      scroll.current?.scrollTo({ y: opened ? Math.min(top, Math.max(offset.current, y + height + 12 - view.current)) : top, animated: false });
    });
  }, []);
  const props = {
    ref: scroll, scrollEventThrottle: 16,
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => { offset.current = event.nativeEvent.contentOffset.y; },
    onLayout: (event: LayoutChangeEvent) => { view.current = event.nativeEvent.layout.height; },
  };
  return { scroll, offset, reveal, props };
}

/** What a tap has opened below itself: without this it could open unseen under the bars, or under a keyboard still up from another field. */
export function Opened({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const part = useRef<HostInstance>(null), reveal = useContext(RevealContext);
  useEffect(() => { Keyboard.dismiss(); if (part.current) reveal(part.current, true); }, []);
  return <View ref={part} style={style}>{children}</View>;
}

/** Takes the user to what has to be corrected: the cursor into a field, the screen reader to anything else. */
export function pointTo(target: Target | null | undefined, message: string, reveal: Reveal | null) {
  if (!target) return;
  if ('isFocused' in target) { announce(message); target.focus(); } else readFrom(target);
  reveal?.(target);
}
