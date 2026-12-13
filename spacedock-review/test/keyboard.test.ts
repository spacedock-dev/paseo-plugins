// How far the comment composer rises above a phone's keyboard: which events are followed per platform,
// and the arithmetic from the panel's measured bottom and the keyboard's top. The numbers are demo
// screen positions in points.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({}));
const { composerInset, keyboardEvents, keyboardTopOf, panelBottomOf } = await import("../client/keyboard");

describe("keyboardEvents", () => {
  it("iOS follows the events sent as the keyboard starts to move; Android the ones sent once it settled", () => {
    expect(keyboardEvents("ios")).toEqual({
      show: ["keyboardWillShow", "keyboardWillChangeFrame"],
      hide: ["keyboardWillHide"],
    });
    expect(keyboardEvents("android")).toEqual({ show: ["keyboardDidShow"], hide: ["keyboardDidHide"] });
  });

  it.each(["web", "windows", "macos"])("%s follows none", (os) => {
    expect(keyboardEvents(os)).toBeNull();
  });
});

describe("keyboardTopOf", () => {
  it("a keyboard with a height: its top edge", () => {
    expect(keyboardTopOf({ endCoordinates: { screenX: 0, screenY: 500, width: 390, height: 300 } })).toBe(500);
  });

  it("a height of 0 (a floating keyboard, or one that left): no keyboard", () => {
    expect(keyboardTopOf({ endCoordinates: { screenX: 0, screenY: 800, width: 390, height: 0 } })).toBeNull();
  });

  it("given the screen's bottom (iOS), a frame that stops short of it floats: no keyboard", () => {
    expect(keyboardTopOf({ endCoordinates: { screenX: 0, screenY: 520, width: 390, height: 160 } }, 800)).toBeNull();
  });

  it("given the screen's bottom, a docked frame reaching it keeps its top", () => {
    const frame = (screenY: number, height: number) => ({
      endCoordinates: { screenX: 0, screenY, width: 390, height },
    });
    expect(keyboardTopOf(frame(464, 336), 800)).toBe(464);
    expect(keyboardTopOf(frame(464.4, 335.4), 800)).toBe(464.4);
  });

  it("given the screen's bottom, a frame whose top is at or below it (the keyboard gone off screen): no keyboard", () => {
    const frame = (screenY: number, height: number) => ({ endCoordinates: { screenX: 0, screenY, width: 390, height } });
    expect(keyboardTopOf(frame(800, 336), 800)).toBeNull();
    expect(keyboardTopOf(frame(799.5, 336), 800)).toBeNull();
    expect(keyboardTopOf(frame(1136, 336), 800)).toBeNull();
  });
});

describe("composerInset", () => {
  const open = { composing: true, keyboardTop: 500, panelBottom: 800 };

  it("the part of the panel the keyboard covers, both on screen", () => {
    expect(composerInset(open)).toBe(300);
  });

  it("a window already resized to the keyboard's top: 0, nothing added twice", () => {
    expect(composerInset({ ...open, panelBottom: 500 })).toBe(0);
  });

  it("a panel ending above the keyboard (a tall host bar, or landscape quirks): never negative", () => {
    expect(composerInset({ ...open, panelBottom: 300 })).toBe(0);
  });

  it("composer closed, keyboard not up, or panel not yet measured: 0", () => {
    expect(composerInset({ ...open, composing: false })).toBe(0);
    expect(composerInset({ ...open, keyboardTop: null })).toBe(0);
    expect(composerInset({ ...open, panelBottom: null })).toBe(0);
  });

  it("fractional positions round to whole points", () => {
    expect(composerInset({ composing: true, keyboardTop: 464.4, panelBottom: 766.2 })).toBe(302);
  });
});

describe("panelBottomOf", () => {
  // The panel from 56 to 800 on screen; measureInWindow gives it `shift` higher on Android (24 while the
  // status bar shows, 0 while it is hidden) and as is on iOS.
  const viewAt = (shift: number) =>
    ({
      measure: (done: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void) =>
        done(0, 0, 390, 744, 0, 56),
      measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) => done(0, 56 - shift, 390, 744),
    }) as unknown as Parameters<typeof panelBottomOf>[0];
  const bottom = (os: string, shift: number) => {
    let got: number | null = null;
    panelBottomOf(viewAt(shift), os, (value) => (got = value));
    return got;
  };

  it("Android: from the root view's top, whatever measureInWindow leaves out above", () => {
    expect(bottom("android", 24)).toBe(800);
    expect(bottom("android", 0)).toBe(800);
  });

  it("iOS: from the window's top, as measureInWindow gives it", () => {
    expect(bottom("ios", 0)).toBe(800);
    expect(bottom("ios", 20)).toBe(780);
  });
});
