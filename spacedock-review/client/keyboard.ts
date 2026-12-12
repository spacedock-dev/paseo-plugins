/**
 * Keeping the comment composer above a phone's keyboard. The composer is the last child of the panel,
 * below its ScrollView, and nothing in the host moves a panel when the keyboard opens, so on a phone the
 * keyboard covers it. While the composer is open, the panel is padded at the bottom by as much of it as
 * the keyboard covers; the ScrollView, which takes the rest, shrinks, and its layout event runs the
 * passage reveal again in the room left.
 *
 * The cover is measured, not assumed: the panel's bottom on screen against the keyboard's top, with the
 * panel measured a frame after the keyboard moved. When the window itself shrinks for the keyboard
 * (Android's resize mode), or is shifted up by it (pan mode), the panel measured then already ends at the
 * keyboard's top, so the cover is 0 and nothing is added twice. A measure from before the keyboard moved
 * is never used with its new top. On the web, the desktop app and wide windows included, nothing listens
 * and nothing changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, Keyboard, type KeyboardEvent, Platform, StatusBar, type View } from "react-native";

/** The keyboard events that move its top edge, per platform; null where no soft keyboard is tracked. */
export function keyboardEvents(os: string): { show: string[]; hide: string[] } | null {
  // iOS says where the keyboard will be as its animation starts; Android only after it settles.
  if (os === "ios") return { show: ["keyboardWillShow", "keyboardWillChangeFrame"], hide: ["keyboardWillHide"] };
  if (os === "android") return { show: ["keyboardDidShow"], hide: ["keyboardDidHide"] };
  return null;
}

/**
 * The keyboard's top edge on screen, or null when it takes no room: hidden, a height of 0, or, given the
 * screen's bottom (iOS, whose frames are in screen points), a frame that stops short of it, as the iPad's
 * floating keyboard does; that one covers no strip along the panel's bottom.
 */
export function keyboardTopOf(event: Pick<KeyboardEvent, "endCoordinates">, screenBottom: number | null = null) {
  const frame = event.endCoordinates;
  if (!frame || frame.height <= 0) return null;
  if (screenBottom !== null && frame.screenY + frame.height < screenBottom - 1) return null;
  return frame.screenY;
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
 * How long a hide that may belong to an earlier composer's keyboard waits for this composer's keyboard
 * to come back (Android announces a keyboard only once it settled, a few hundred ms after the focus).
 */
export const LATE_HIDE_MS = 600;

/**
 * The panel's bottom padding while the composer is open, whether the keyboard is up for it, and the
 * props its root view needs to be measured; all empty on the web. The keyboard is followed whether or
 * not the composer is open, so a composer opened while the keyboard is already up rises at once; the
 * padding itself applies only while it is open, so closing it (Cancel, Send, another tab) leaves no gap,
 * whether or not a hide event comes.
 */
export function useComposerInset(composing: boolean) {
  const os = Platform.OS;
  const native = keyboardEvents(os) !== null;
  const panelRef = useRef<View>(null);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  // The panel's bottom, with the keyboard top it was measured under: a measure asked for before the
  // keyboard moved says nothing about the panel after it (the window may since have shrunk or panned).
  const [panel, setPanel] = useState<{ bottom: number; under: number | null } | null>(null);
  // What the event handlers read: the keyboard top as last heard, whether the composer is open, and
  // when (in event order) the composer last opened and the keyboard was last announced.
  const live = useRef({ top: null as number | null, composing, openedAt: 0, shownAt: 0, clock: 0 });
  live.current.composing = composing;
  const frame = useRef<number | null>(null);
  const lateHide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(0);

  const measure = useCallback(() => {
    const under = live.current.top;
    panelRef.current?.measureInWindow((_x, y, _width, height) => setPanel({ bottom: y + height, under }));
  }, []);
  const moveTo = useCallback(
    (top: number | null) => {
      if (top === live.current.top) return;
      live.current.top = top;
      setKeyboardTop(top);
      if (top === null) return;
      // Measure once the frame the keyboard moved in has passed, by when a resized or panned window has
      // moved the panel; the panel's own layout event measures again whenever it changes.
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        measure();
      });
    },
    [measure],
  );
  const cancelLateHide = useCallback(() => {
    if (lateHide.current !== null) clearTimeout(lateHide.current);
    lateHide.current = null;
  }, []);
  // A layout of the panel (a resized window, a host bar, the composer opening): measure again, and on
  // Android first take the keyboard as React Native last announced it, so a panel that missed the event
  // (laid out while the keyboard was already up) still knows it. Keyboard.metrics() is fed by the same
  // Android events this hook follows; on iOS the frame-change events it follows are the newer word.
  const onLayout = useCallback(() => {
    if (os === "android" && lateHide.current === null) {
      const metrics = Keyboard.metrics();
      moveTo(metrics ? keyboardTopOf({ endCoordinates: metrics }) : null);
    }
    measure();
  }, [os, measure, moveTo]);

  useEffect(() => {
    if (composing) live.current.openedAt = ++live.current.clock;
  }, [composing]);
  useEffect(() => {
    const events = keyboardEvents(Platform.OS);
    if (!events) return;
    const screenBottom = () => (Platform.OS === "ios" ? Dimensions.get("screen").height : null);
    const hide = () => {
      lateHide.current = null;
      moveTo(null);
    };
    const subscriptions = [
      ...events.show.map((name) =>
        Keyboard.addListener(name as "keyboardDidShow", (event) => {
          cancelLateHide();
          live.current.shownAt = ++live.current.clock;
          moveTo(keyboardTopOf(event, screenBottom()));
        }),
      ),
      ...events.hide.map((name) =>
        Keyboard.addListener(name as "keyboardDidHide", () => {
          cancelLateHide();
          // A hide for a keyboard announced before this composer opened can be the earlier composer's
          // keyboard leaving while this one's comes back up: keep the padding until this composer's
          // keyboard is announced, or for a moment if none is.
          const now = live.current;
          if (now.composing && now.top !== null && now.openedAt > now.shownAt) {
            lateHide.current = setTimeout(hide, LATE_HIDE_MS);
            return;
          }
          hide();
        }),
      ),
    ];
    return () => {
      subscriptions.forEach((subscription) => subscription.remove());
      cancelLateHide();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [moveTo, cancelLateHide]);

  const windowTop = os === "android" ? (StatusBar.currentHeight ?? 0) : 0;
  const up = native && composing && keyboardTop !== null;
  // Until the panel is measured under the keyboard's current top, the padding stays as it was: 0 when
  // the keyboard has just come up, the old cover when its height changed.
  const fresh = panel !== null && panel.under === keyboardTop;
  const inset = !up
    ? 0
    : fresh
      ? composerInset({ composing, keyboardTop, panelBottom: panel.bottom, windowTop })
      : held.current;
  held.current = inset;
  return { native, up, inset, panelProps: native ? { ref: panelRef, onLayout } : {} };
}
