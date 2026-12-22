import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Platform, type HostInstance } from 'react-native';

// What the phones do differently, in one place.

/** iOS has no live regions, so changes are spoken by hand there; Android reads accessibilityLiveRegion. */
export const announce = (text: string) => { if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text); };

/** Moves the screen reader, so that a change of page is told once, by the heading it lands on. */
export function readFrom(heading: HostInstance | null | undefined) {
  if (heading && Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
}

/** Android's back button and gesture, while `active`. Used once, in App.tsx: two listeners would answer in the order they were added. */
export function useBack(active: boolean, back: () => void) {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { latest.current(); return true; });
    return () => sub.remove();
  }, [active]);
}

/** How dialogs and sheets appear: not at all when the phone asks for less motion. */
export function useFade(): 'fade' | 'none' {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => sub.remove();
  }, []);
  return reduced ? 'none' : 'fade';
}

/** True while the app is not in front: the app switcher must not show names or travel times. */
export function useAway(): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setAway(state !== 'active'));
    return () => sub.remove();
  }, []);
  return away && Platform.OS !== 'web';
}
