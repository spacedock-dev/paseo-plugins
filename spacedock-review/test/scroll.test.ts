import { describe, expect, it } from "vitest";
import { afterSend, type Focus, isComposing, revealOffset, tapBubble } from "../client/scroll";

// A panel 800 px tall; the composer, when open, takes about 250 px of it.
const PANEL = 800;
const COMPOSER = 250;
const MARGIN = 16;

describe("revealOffset", () => {
  it("scrolls a passage hidden by the composer so its bottom and comments sit just above it", () => {
    // The last passage ends at 760 px with the panel at the top: visible before the composer opens.
    expect(revealOffset({ blockY: 700, blockHeight: 60, viewportHeight: PANEL, offset: 0, margin: MARGIN })).toBeNull();
    // Selecting it opens the composer (viewport 550) and its two comment cards (+220 px).
    const y = revealOffset({ blockY: 700, blockHeight: 280, viewportHeight: PANEL - COMPOSER, offset: 0, margin: MARGIN });
    expect(y).toBe(700 + 280 + MARGIN - (PANEL - COMPOSER));
    // At that offset the passage's bottom edge is inside the viewport, MARGIN above the composer.
    expect(700 + 280 - y! + MARGIN).toBe(PANEL - COMPOSER);
  });

  it("accounts for the current offset and scrolls only by what is missing", () => {
    expect(revealOffset({ blockY: 1200, blockHeight: 100, viewportHeight: 550, offset: 700, margin: MARGIN })).toBe(
      1200 + 100 + MARGIN - 550,
    );
  });

  it("keeps the passage's bottom in view after Send, with the new comment and the composer closed", () => {
    // Before Send: passage with one comment, composer open, scrolled so its bottom shows.
    const before = revealOffset({ blockY: 700, blockHeight: 180, viewportHeight: 550, offset: 0, margin: MARGIN });
    expect(before).toBe(346);
    // After Send the composer closes (viewport 800) and the new comment adds 110 px: still in view, no move.
    expect(revealOffset({ blockY: 700, blockHeight: 290, viewportHeight: 800, offset: 346, margin: MARGIN })).toBeNull();
    // On a short panel the larger passage would fall below the fold: scroll to its new bottom.
    expect(revealOffset({ blockY: 700, blockHeight: 290, viewportHeight: 500, offset: 346, margin: MARGIN })).toBe(
      700 + 290 + MARGIN - 500,
    );
  });

  it("does not move a passage that is already in view", () => {
    expect(revealOffset({ blockY: 100, blockHeight: 80, viewportHeight: 550, offset: 0, margin: MARGIN })).toBeNull();
    // Fully visible with less clearance than the margin (10 px): still does not move.
    expect(revealOffset({ blockY: 440, blockHeight: 100, viewportHeight: 550, offset: 0, margin: MARGIN })).toBeNull();
    // Bottom exactly at the viewport's edge counts as visible.
    expect(revealOffset({ blockY: 450, blockHeight: 100, viewportHeight: 550, offset: 0, margin: MARGIN })).toBeNull();
    // One pixel hidden: scrolls that pixel plus the margin.
    expect(revealOffset({ blockY: 451, blockHeight: 100, viewportHeight: 550, offset: 0, margin: MARGIN })).toBe(1 + MARGIN);
    // A passage that exactly fills the view does not move either.
    expect(revealOffset({ blockY: 200, blockHeight: 550, viewportHeight: 550, offset: 200, margin: MARGIN })).toBeNull();
  });

  it("scrolls up to a passage cut off above, or left entirely above after a long thread closed", () => {
    // Top cut off by 100 px: scroll up to its top, MARGIN above it.
    expect(revealOffset({ blockY: 100, blockHeight: 300, viewportHeight: 550, offset: 200, margin: MARGIN })).toBe(
      100 - MARGIN,
    );
    // Passage A (y=1000) had a 900 px thread open; the reader scrolled to 1700 and tapped passage B
    // just below it. A's thread closes, so B moves up from y=1960 to y=1060, above the view at 1700.
    expect(revealOffset({ blockY: 1060, blockHeight: 60, viewportHeight: 550, offset: 1700, margin: MARGIN })).toBe(
      1060 - MARGIN,
    );
  });

  it("never cuts the top of a passage that fits to make room for the margin", () => {
    // A 545 px passage in a 550 px view, hidden below: only 5 px of margin fit, so its top stays in.
    const y = revealOffset({ blockY: 1000, blockHeight: 545, viewportHeight: 550, offset: 0, margin: MARGIN })!;
    expect(y).toBe(1000 + 545 + 5 - 550);
    expect(y).toBeLessThanOrEqual(1000);
    // The same, hidden above: its bottom stays in.
    const up = revealOffset({ blockY: 1000, blockHeight: 545, viewportHeight: 550, offset: 1200, margin: MARGIN })!;
    expect(up).toBe(1000 - 5);
    expect(up + 550).toBeGreaterThanOrEqual(1000 + 545);
  });

  it("shows the top of a passage taller than the view", () => {
    // Hidden below.
    expect(revealOffset({ blockY: 1000, blockHeight: 900, viewportHeight: 550, offset: 0, margin: MARGIN })).toBe(1000);
    // Top visible, bottom cut off.
    expect(revealOffset({ blockY: 1000, blockHeight: 900, viewportHeight: 550, offset: 700, margin: MARGIN })).toBe(1000);
    // Hidden above.
    expect(revealOffset({ blockY: 1000, blockHeight: 900, viewportHeight: 550, offset: 2500, margin: MARGIN })).toBe(1000);
    // Already filling the view while the reader is inside it: no move.
    expect(revealOffset({ blockY: 1000, blockHeight: 900, viewportHeight: 550, offset: 1200, margin: MARGIN })).toBeNull();
  });

  it("waits for real measurements", () => {
    expect(revealOffset({ blockY: 700, blockHeight: 100, viewportHeight: 0, offset: 0, margin: MARGIN })).toBeNull();
    expect(revealOffset({ blockY: 700, blockHeight: 0, viewportHeight: 550, offset: 0, margin: MARGIN })).toBeNull();
  });
});

describe("focus", () => {
  it("tapping a bubble opens the composer on that passage; tapping it again while writing closes it", () => {
    const open = tapBubble(null, "b7");
    expect(open).toEqual({ key: "b7", composing: true });
    expect(tapBubble(open, "b7")).toBeNull();
    expect(tapBubble(open, "b2")).toEqual({ key: "b2", composing: true });
  });

  it("after Send the passage stays open with its comments shown and the composer closed", () => {
    const sent = afterSend({ key: "b7", composing: true }, "b7");
    expect(sent).toEqual({ key: "b7", composing: false });
    // Tapping the same bubble again opens the composer, it does not close the passage.
    expect(tapBubble(sent, "b7")).toEqual({ key: "b7", composing: true });
    expect(afterSend(null as Focus, "b7")).toBeNull();
  });

  it("a send that finishes after the reader moved to another passage leaves that passage alone", () => {
    // Sent on b7, then opened b2 and started writing before b7's request finished.
    const writingB2 = tapBubble({ key: "b7", composing: true }, "b2");
    expect(isComposing(writingB2, "b7")).toBe(false);
    expect(isComposing(writingB2, "b2")).toBe(true);
    expect(afterSend(writingB2, "b7")).toEqual({ key: "b2", composing: true });
    // Closed everything meanwhile: stays closed.
    expect(afterSend(null, "b7")).toBeNull();
    // Still on b7: its composer closes and b7 stays open.
    expect(isComposing({ key: "b7", composing: true }, "b7")).toBe(true);
  });
});
