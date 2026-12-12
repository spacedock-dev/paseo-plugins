/**
 * Keeping the comment composer above a phone's keyboard. The composer is the last child of the panel,
 * below its ScrollView, and nothing in the host moves a panel when the keyboard opens, so on a phone the
 * keyboard covers it. While the composer is open, the panel is padded at the bottom by as much of it as
 * the keyboard covers; the ScrollView, which takes the rest, shrinks, and its layout event runs the
 * passage reveal again in the room left.
 *
 * The cover is measured, not assumed: the panel's bottom on screen against the keyboard's top. When
 * the window itself shrinks for the keyboard (Android's resize mode), the panel's bottom already sits
 * at the keyboard's top, so the cover is 0 and nothing is added twice. On the web, the desktop app and
 * wide windows included, nothing listens and nothing changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, type KeyboardEvent, Platform, StatusBar, type View } from "react-native";

/** The keyboard events that move its top edge, per platform; null where no soft keyboard is tracked. */
export function keyboardEvents(os: string): { show: string[]; hide: string[] } | null {
  // iOS says where the keyboard will be as its animation starts; Android only after it settles.
  if (os === "ios") return { show: ["keyboardWillShow", "keyboardWillChangeFrame"], hide: ["keyboardWillHide"] };
  if (os === "android") return { show: ["keyboardDidShow"], hide: ["keyboardDidHide"] };
  return null;
}

/** The keyboard's top edge on screen, or null when it takes no room (hidden, or a height of 0). */
export function keyboardTopOf(event: Pick<KeyboardEvent, "endCoordinates">): number | null {
  const frame = event.endCoordinates;
  return frame && frame.height > 0 ? frame.screenY : null;
}

/**
 * How far the composer has to rise: the part of the panel the keyboard covers, while the composer is
 * open. `panelBottom` is the panel's bottom as measureInWindow gives it; `windowTop` is what that
 * measure leaves out above it compared with the keyboard's screen position (the status bar on Android,
 * 0 on iOS). Nothing is known, or the composer is closed: 0.
 */
export function composerInset({
  composing,
  keyboardTop,
  panelBottom,
  windowTop,
}: {
  composing: boolean;
  keyboardTop: number | null;
  panelBottom: number | null;
  windowTop: number;
}): number {
  if (!composing || keyboardTop === null || panelBottom === null) return 0;
  return Math.max(0, Math.round(panelBottom + windowTop - keyboardTop));
}

/**
 * The panel's bottom padding while the composer is open, and the props its root view needs to be
 * measured; both empty on the web. The keyboard is followed whether or not the composer is open, so a
 * composer opened while the keyboard is already up rises at once; the padding itself applies only while
 * it is open, so closing it (Cancel, Send, another tab) leaves no gap, whether or not a hide event comes.
 */
export function useComposerInset(composing: boolean) {
  const native = keyboardEvents(Platform.OS) !== null;
  const panelRef = useRef<View>(null);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  const [panelBottom, setPanelBottom] = useState<number | null>(null);
  const measure = useCallback(() => {
    panelRef.current?.measureInWindow((_x, y, _width, height) => setPanelBottom(y + height));
  }, []);
  useEffect(() => {
    const events = keyboardEvents(Platform.OS);
    if (!events) return;
    const subscriptions = [
      ...events.show.map((name) =>
        Keyboard.addListener(name as "keyboardDidShow", (event) => {
          setKeyboardTop(keyboardTopOf(event));
          measure();
        }),
      ),
      ...events.hide.map((name) => Keyboard.addListener(name as "keyboardDidHide", () => setKeyboardTop(null))),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, [measure]);
  const inset = composerInset({
    composing,
    keyboardTop,
    panelBottom,
    windowTop: Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0,
  });
  return { native, inset, panelProps: native ? { ref: panelRef, onLayout: measure } : {} };
}
