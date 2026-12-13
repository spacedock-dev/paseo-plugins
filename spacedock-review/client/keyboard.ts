/**
 * Keeping the comment composer above a phone's keyboard. The composer is the last child of the panel,
 * below its ScrollView, and nothing in the host moves a panel when the keyboard opens, so on a phone the
 * keyboard covers it. While the composer is open, the panel is padded at the bottom by as much of it as
 * the keyboard covers; the ScrollView, which takes the rest, shrinks, and its layout event runs the
 * passage reveal again in the room left.
 *
 * The cover is measured, not assumed: the panel's bottom on screen against the keyboard's top, with the
 * panel measured once the window has settled for the keyboard (on Android, the panel's next layout or a
 * short wait with none; on iOS, whose window never resizes, the next frame). When the window itself
 * shrinks for the keyboard (Android's resize mode), the panel measured then already ends at the
 * keyboard's top, so the cover is 0 and nothing is added twice. A measure from before the window settled
 * is never used with the keyboard's new top. A window shifted up by the keyboard (pan mode) is not seen
 * from here and would leave a gap. On the web, the desktop app and wide windows included, nothing
 * listens and nothing changes.
 *
 * Where the panel is on screen: on iOS, measureInWindow (the window is the screen). On Android, the
 * panel's position from the top of React Native's root view (measure's pageY), not measureInWindow:
 * React Native's Android measureInWindow counts from the top of the window's visible frame, which is
 * below the status bar while it shows and at the screen's top while it is hidden, and nothing in JS says
 * which (StatusBar.currentHeight also counts a camera cutout, so it stays non-zero with the bar hidden).
 * The root view of an edge-to-edge window, the only kind Android 15 and later give an app that targets
 * them, starts at the screen's top, where the keyboard's screenY counts from. A window that is not edge
 * to edge starts below the status bar; resized for the keyboard, its cover is 0 either way, but one that
 * is not resized would come out short by the status bar.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Keyboard,
  type KeyboardEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  type ScrollView as NativeScrollView,
  type View,
} from "react-native";
import { revealOffset } from "./scroll";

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
 * floating keyboard does (that one covers no strip along the panel's bottom), or one whose top is at or
 * below it, as the frame a leaving keyboard ends at.
 */
export function keyboardTopOf(event: Pick<KeyboardEvent, "endCoordinates">, screenBottom: number | null = null) {
  const frame = event.endCoordinates;
  if (!frame || frame.height <= 0) return null;
  if (screenBottom !== null && frame.screenY + frame.height < screenBottom - 1) return null;
  if (screenBottom !== null && frame.screenY >= screenBottom - 1) return null;
  return frame.screenY;
}

/**
 * How far the composer has to rise: the part of the panel the keyboard covers, while the composer is
 * open. `panelBottom` is the panel's bottom on screen, counted from where the keyboard's top is (see
 * panelBottomOf). Nothing is known, or the composer is closed: 0.
 */
export function composerInset({
  composing,
  keyboardTop,
  panelBottom,
}: {
  composing: boolean;
  keyboardTop: number | null;
  panelBottom: number | null;
}): number {
  if (!composing || keyboardTop === null || panelBottom === null) return 0;
  return Math.max(0, Math.round(panelBottom - keyboardTop));
}

/**
 * Measures the panel's bottom on screen, as the keyboard's screenY counts: on Android from the root
 * view's top (measure's pageY; see the file comment for why not measureInWindow), elsewhere from the
 * window's (measureInWindow).
 */
export function panelBottomOf(view: View, os: string, done: (bottom: number) => void) {
  if (os === "android") view.measure((_x, _y, _width, height, _pageX, pageY) => done(pageY + height));
  else view.measureInWindow((_x, y, _width, height) => done(y + height));
}

/**
 * How long, after an Android show event, the panel's own layout has to report the window's change
 * before the panel is measured anyway. Android announces the keyboard once it settled, but a window
 * resized for it (adjustResize) reaches the panel's layout a little later, and a measure taken before
 * that still gives the old panel, whose bottom the keyboard seems to cover. Where the window is not
 * resized (edge to edge, adjustNothing) no layout comes, and the padding follows after this wait.
 */
export const SETTLE_MS = 250;

/**
 * How long a closed composer's keyboard may take to send its hide. A hide that comes within this time
 * after a composer closed with the keyboard up, while a new composer is open, is the old keyboard
 * leaving; it waits this long for the new composer's keyboard to come back. Any other hide (Back) is
 * applied at once.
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
  // The panel's bottom, with the keyboard top it was measured under once the window had settled for
  // it; `under` is undefined for a measure taken before then, which says nothing about the panel after
  // the keyboard moved (the window may yet shrink or pan).
  const [panel, setPanel] = useState<{ bottom: number; under: number | null | undefined } | null>(null);
  // What the event handlers read: the keyboard top as last heard, whether the window has settled for
  // it, and whether the composer is open.
  const live = useRef({ top: null as number | null, settled: true, composing });
  const settle = useRef<{ cancel: () => void } | null>(null);
  // A hide still owed by a composer that closed with the keyboard up, and one held back for that reason.
  const owedHide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lateHide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(0);
  // Whether a keyboard event has come since the listeners were added: a newer word than Keyboard.metrics().
  const heard = useRef(false);

  const measure = useCallback(() => {
    const under = live.current.settled ? live.current.top : undefined;
    const view = panelRef.current;
    if (view) panelBottomOf(view, Platform.OS, (bottom) => setPanel({ bottom, under }));
  }, []);
  const cancelSettle = useCallback(() => {
    settle.current?.cancel();
    settle.current = null;
  }, []);
  const moveTo = useCallback(
    (top: number | null) => {
      if (top === live.current.top) return;
      live.current.top = top;
      setKeyboardTop(top);
      cancelSettle();
      live.current.settled = top === null;
      if (top === null) return;
      // Measure once the window has settled for the keyboard: on iOS, whose window never resizes, the
      // next frame; on Android at the panel's next layout, or after SETTLE_MS with none.
      const done = () => {
        settle.current = null;
        live.current.settled = true;
        measure();
      };
      if (Platform.OS === "android") {
        const timer = setTimeout(done, SETTLE_MS);
        settle.current = { cancel: () => clearTimeout(timer) };
      } else {
        const id = requestAnimationFrame(done);
        settle.current = { cancel: () => cancelAnimationFrame(id) };
      }
    },
    [measure, cancelSettle],
  );
  const cancelLateHide = useCallback(() => {
    if (lateHide.current !== null) clearTimeout(lateHide.current);
    lateHide.current = null;
  }, []);
  const cancelOwedHide = useCallback(() => {
    if (owedHide.current !== null) clearTimeout(owedHide.current);
    owedHide.current = null;
  }, []);
  // A layout of the panel (a resized window, a host bar, the composer opening): the window has settled
  // for the keyboard, so measure again. On Android first take the keyboard as React Native last
  // announced it, so a panel that missed the event (laid out while the keyboard was already up) still
  // knows it. Keyboard.metrics() is fed by the same Android events this hook follows; on iOS the
  // frame-change events it follows are the newer word.
  const onLayout = useCallback(() => {
    if (os === "android" && lateHide.current === null) {
      const metrics = Keyboard.metrics();
      moveTo(metrics ? keyboardTopOf({ endCoordinates: metrics }) : null);
    }
    cancelSettle();
    live.current.settled = true;
    measure();
  }, [os, measure, moveTo, cancelSettle]);

  useEffect(() => {
    const was = live.current.composing;
    live.current.composing = composing;
    // A composer closing with the keyboard up owes a hide, if its keyboard goes; one that has not come
    // within LATE_HIDE_MS is not coming (the keyboard stayed up).
    if (was && !composing && live.current.top !== null) {
      cancelOwedHide();
      owedHide.current = setTimeout(() => (owedHide.current = null), LATE_HIDE_MS);
    }
  }, [composing, cancelOwedHide]);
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
          heard.current = true;
          cancelLateHide();
          cancelOwedHide();
          moveTo(keyboardTopOf(event, screenBottom()));
        }),
      ),
      ...events.hide.map((name) =>
        Keyboard.addListener(name as "keyboardDidHide", () => {
          heard.current = true;
          cancelLateHide();
          // The hide a closed composer owed, arriving after another composer opened: the earlier
          // keyboard leaving while this one's comes back up. Keep the padding until this composer's
          // keyboard is announced, or for a moment if none is. Any other hide (Back) applies at once.
          const late = live.current.composing && owedHide.current !== null;
          cancelOwedHide();
          if (late) {
            lateHide.current = setTimeout(hide, LATE_HIDE_MS);
            return;
          }
          hide();
        }),
      ),
    ];
    // On iOS a panel mounted with the keyboard already up (raised for another input) hears no will-event
    // until the keyboard moves again, so it starts from the keyboard React Native last announced; the
    // will-events it follows are newer, so once one came it is not read again. Android reads it at the
    // panel's layout (onLayout).
    if (Platform.OS === "ios" && !heard.current) {
      const metrics = Keyboard.metrics();
      if (metrics) moveTo(keyboardTopOf({ endCoordinates: metrics }, screenBottom()));
    }
    return () => {
      subscriptions.forEach((subscription) => subscription.remove());
      cancelLateHide();
      cancelOwedHide();
      cancelSettle();
    };
  }, [moveTo, cancelLateHide, cancelOwedHide, cancelSettle]);

  const up = native && composing && keyboardTop !== null;
  // Until the panel is measured under the keyboard's current top, after the window settled for it, the
  // padding stays as it was: 0 when the keyboard has just come up, the old cover when its height changed.
  const fresh = panel !== null && panel.under === keyboardTop;
  const inset = !up
    ? 0
    : fresh
      ? composerInset({ composing, keyboardTop, panelBottom: panel.bottom })
      : held.current;
  held.current = inset;
  return { native, up, inset, panelProps: native ? { ref: panelRef, onLayout } : {} };
}

/** The composer's fields the reader can type in. */
export type ComposerField = "quote" | "body" | "as";

/** Room left beside a field scrolled into the composer's view. */
const FIELD_MARGIN = 8;

/**
 * Keeps the focused field in the composer's view on a phone. With the keyboard up the composer shrinks
 * to the room above it and its fields scroll (see the ScrollView in review-panel.tsx), but nothing there
 * follows focus: the body autofocuses before the keyboard's padding shrinks the composer, so a long
 * Quote above it can leave it below the view, focused and hidden. The field that has focus is brought
 * into view when it gains focus, when its own layout changes and when the composer's view changes
 * height, with the same rule as a passage's reveal (revealOffset). Off a phone nothing is wired.
 * `scrollProps` go on the composer's ScrollView; `focusProps(name)` on a field, `layoutProps(name)` on
 * the view whose place counts for it (the field, or for "as" its row with Cancel and Send).
 */
export function useComposerScroll(native: boolean, composing: boolean) {
  const scrollRef = useRef<NativeScrollView>(null);
  const focused = useRef<ComposerField | null>(null);
  const places = useRef<Partial<Record<ComposerField, { y: number; height: number }>>>({});
  const view = useRef({ height: 0, offset: 0 });

  // A composer that closes takes its fields and its ScrollView with it; the next one starts at the top.
  useEffect(() => {
    if (composing) return;
    focused.current = null;
    places.current = {};
    view.current = { height: 0, offset: 0 };
  }, [composing]);

  const keep = useCallback(() => {
    const name = focused.current;
    const at = name ? places.current[name] : undefined;
    if (!at) return;
    const y = revealOffset({
      blockY: at.y,
      blockHeight: at.height,
      viewportHeight: view.current.height,
      offset: view.current.offset,
      margin: FIELD_MARGIN,
    });
    if (y === null) return;
    view.current.offset = y;
    scrollRef.current?.scrollTo({ y, animated: true });
  }, []);

  const scrollProps = {
    ref: scrollRef,
    scrollEventThrottle: 32,
    onLayout: (e: LayoutChangeEvent) => {
      view.current.height = e.nativeEvent.layout.height;
      keep();
    },
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      view.current.offset = e.nativeEvent.contentOffset.y;
    },
  };
  const focusProps = (name: ComposerField) =>
    native
      ? {
          onFocus: () => {
            focused.current = name;
            keep();
          },
          onBlur: () => {
            if (focused.current === name) focused.current = null;
          },
        }
      : {};
  const layoutProps = (name: ComposerField) =>
    native
      ? {
          onLayout: (e: LayoutChangeEvent) => {
            const { y, height } = e.nativeEvent.layout;
            places.current[name] = { y, height };
            if (focused.current === name) keep();
          },
        }
      : {};
  return { scrollProps, focusProps, layoutProps };
}
