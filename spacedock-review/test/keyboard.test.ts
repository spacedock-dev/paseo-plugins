// How far the comment composer rises above a phone's keyboard: which events are followed per platform,
// and the arithmetic from the panel's measured bottom and the keyboard's top. The numbers are demo
// screen positions in points.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({}));
const { composerInset, keyboardEvents, keyboardTopOf } = await import("../client/keyboard");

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

  it("given the screen's bottom, a docked frame reaching it, or one leaving below it, keeps its top", () => {
    const frame = (screenY: number, height: number) => ({
      endCoordinates: { screenX: 0, screenY, width: 390, height },
    });
    expect(keyboardTopOf(frame(464, 336), 800)).toBe(464);
    expect(keyboardTopOf(frame(464.4, 335.4), 800)).toBe(464.4);
    expect(keyboardTopOf(frame(800, 336), 800)).toBe(800);
  });
});

describe("composerInset", () => {
  const open = { composing: true, keyboardTop: 500, panelBottom: 776, windowTop: 24 };

  it("the part of the panel the keyboard covers, the status bar the measure leaves out counted back in", () => {
    expect(composerInset(open)).toBe(300);
  });

  it("a window already resized to the keyboard's top: 0, nothing added twice", () => {
    expect(composerInset({ ...open, panelBottom: 476 })).toBe(0);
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
    expect(composerInset({ composing: true, keyboardTop: 464.4, panelBottom: 766.2, windowTop: 0 })).toBe(302);
  });
});
