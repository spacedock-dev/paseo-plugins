import { describe, expect, it } from "vitest";
import { dismissUpdated, EMPTY_SWAP, hasUnsent, receive, settle, takeWaiting } from "../client/swap";
import type { ReviewSnapshot } from "../shared/review";

const snap = (version: number, second: number, over: Partial<ReviewSnapshot> = {}): ReviewSnapshot => ({
  shareUrl: "https://review.spacedock.md/r/a",
  briefingId: `briefing:v${version}`,
  version,
  question: null,
  publishedAt: null,
  artifactSha256: null,
  documentName: "plan.md",
  mediaType: "text/markdown",
  document: `v${version}`,
  reviewerName: "Guest",
  publisherAccess: false,
  commentSource: "session",
  publisherReadError: null,
  decideUrl: null,
  comments: [],
  decision: null,
  fetchedAt: `2026-12-13T10:00:${String(second).padStart(2, "0")}.000Z`,
  ...over,
});
const comment = { id: "c", author: "A", authorKind: "person" as const, body: "b", quote: "q", receivedAt: null, earlierVersion: false, mine: false };

describe("what a panel shows as snapshots arrive", () => {
  it("shows the stored snapshot, then the fresh one of the same version without a notice", () => {
    let s = receive(EMPTY_SWAP, snap(1, 1), false);
    expect(s.shown?.fetchedAt).toContain(":01");
    s = receive(s, snap(1, 9, { comments: [comment] }), false);
    expect(s.shown?.comments).toHaveLength(1);
    expect(s.updatedTo).toBeNull();
    expect(s.waiting).toBeNull();
  });

  it("swaps a new version in with 'Updated to vN' when nothing is unsent", () => {
    const s = receive(receive(EMPTY_SWAP, snap(1, 1), false), snap(2, 2), false);
    expect(s.shown?.version).toBe(2);
    expect(s.updatedTo).toBe(2);
    expect(dismissUpdated(s).updatedTo).toBeNull();
  });

  it("holds a new version back while something is unsent and shows it on press", () => {
    let s = receive(receive(EMPTY_SWAP, snap(1, 1), false), snap(2, 2), true);
    expect(s.shown?.version).toBe(1);
    expect(s.waiting?.version).toBe(2);
    expect(s.updatedTo).toBeNull();
    // Same-version comments still arrive on the shown version meanwhile.
    s = receive(s, snap(1, 3, { comments: [comment] }), true);
    expect(s.shown?.comments).toHaveLength(1);
    expect(s.waiting?.version).toBe(2);
    expect(settle(s, true)).toBe(s);
    s = takeWaiting(s);
    expect(s.shown?.version).toBe(2);
    expect(s.waiting).toBeNull();
  });

  it("shows the waiting version when the unsent comment is sent or dropped", () => {
    const held = receive(receive(EMPTY_SWAP, snap(1, 1), false), snap(2, 2), true);
    const s = settle(held, false);
    expect(s.shown?.version).toBe(2);
    expect(s.updatedTo).toBe(2);
  });

  it("keeps the newest waiting version and ignores older replies", () => {
    let s = receive(receive(EMPTY_SWAP, snap(1, 1), false), snap(3, 5), true);
    s = receive(s, snap(2, 6), true);
    expect(s.waiting?.version).toBe(3);
    s = receive(s, snap(4, 7), true);
    expect(s.waiting?.version).toBe(4);
  });

  it("does not go back to an older reply", () => {
    let s = receive(EMPTY_SWAP, snap(2, 5), false);
    s = receive(s, snap(1, 9), false);
    expect(s.shown?.version).toBe(2);
    s = receive(s, snap(2, 3, { comments: [comment] }), false);
    expect(s.shown?.comments).toHaveLength(0);
  });

  it("two panels on one link: a clean one swaps, one with a draft keeps its version", () => {
    const start = receive(EMPTY_SWAP, snap(1, 1), false);
    const arriving = snap(2, 2);
    const clean = receive(start, arriving, false);
    const dirty = receive(start, arriving, true);
    expect(clean.shown?.version).toBe(2);
    expect(dirty.shown?.version).toBe(1);
    expect(dirty.waiting?.version).toBe(2);
  });

  it("a different link replaces what was shown", () => {
    const s = receive(receive(EMPTY_SWAP, snap(1, 1), false), snap(1, 2, { shareUrl: "https://review.spacedock.md/r/b" }), true);
    expect(s.shown?.shareUrl).toMatch(/\/r\/b$/);
    expect(s.waiting).toBeNull();
  });

  it("counts a draft with text, or a send in flight, as unsent", () => {
    expect(hasUnsent({ key: "k", composing: true }, "  ", false)).toBe(false);
    expect(hasUnsent({ key: "k", composing: true }, "hi", false)).toBe(true);
    expect(hasUnsent(null, "", true)).toBe(true);
    expect(hasUnsent({ key: "k", composing: false }, "hi", false)).toBe(false);
  });

  it("counts an edited quote with an empty body as unsent", () => {
    expect(hasUnsent({ key: "k", composing: true }, "", false, true)).toBe(true);
    expect(hasUnsent({ key: "k", composing: false }, "", false, true)).toBe(false);
    expect(hasUnsent({ key: "k", composing: true }, "", false, false)).toBe(false);
  });

  it("a newer read with less access replaces the shown comments at once, even with something unsent", () => {
    const owner = receive(EMPTY_SWAP, snap(1, 1, { publisherAccess: true, commentSource: "publisher", comments: [comment] }), false);
    const s = receive(owner, snap(2, 2, { publisherAccess: false, commentSource: "session", comments: [] }), true);
    expect(s.shown?.version).toBe(1);
    expect(s.shown?.comments).toEqual([]);
    expect(s.shown?.publisherAccess).toBe(false);
    expect(s.waiting?.version).toBe(2);
  });
});
