// "Decide on the page": the owner's one button and a reader's notice. Demo share id and fake credentials only.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

// The control is drawn from plain elements; nothing here needs a native renderer.
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon" }));

const { DecideControl, decideTarget, READER_NOTICE } = await import("../client/decide");
const { Button } = await import("../client/ui");
type Look = Parameters<typeof DecideControl>[0]["look"];
const look = {
  theme: { colors: new Proxy({}, { get: () => "#000000" }) },
  brand: { mono: "monospace", dark: false },
} as unknown as Look;

const DECIDE = `${SHARE}#decide`;

async function loadRelay() {
  vi.resetModules();
  return import("../server/relay");
}

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  await state.cleanup();
  vi.unstubAllGlobals();
});

const entered = (overrides?: Record<string, unknown>) =>
  json(enterAnswer(overrides), { cookies: [roomCookie()] });

/** Every Button and every Text string the control draws. */
function drawn(node: ReactNode): { buttons: Array<{ label: string; onPress(): void }>; texts: string[] } {
  const buttons: Array<{ label: string; onPress(): void }> = [];
  const texts: string[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === "string") return void texts.push(n);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<{ label: string; onPress(): void; children?: ReactNode }>;
    if (el.type === Button) buttons.push(el.props);
    walk(el.props.children);
  };
  walk(node);
  return { buttons, texts };
}

describe("decideUrl from openReview", () => {
  it("is <shareUrl>#decide for the paired owner, on the session's origin", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => (call.method === "POST" ? entered() : json({ results: [] })));
    const snap = await openReview(`${SHARE}#comment-3`);
    expect(snap.publisherAccess).toBe(true);
    expect(snap.decideUrl).toBe(DECIDE);
  });

  it("is null when this computer is not paired", async () => {
    const { openReview } = await loadRelay();
    const calls = mockFetch(() => entered());
    const snap = await openReview(SHARE);
    expect(snap.decideUrl).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it.each([401, 403, 404])("is null when the publisher read says not the owner (%i)", async (status) => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => (call.method === "POST" ? entered() : json({ error: "no" }, { status })));
    expect((await openReview(SHARE)).decideUrl).toBeNull();
  });

  it("is null when the results list answers 500", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => (call.method === "POST" ? entered() : json({ error: "down" }, { status: 500 })));
    const snap = await openReview(SHARE);
    expect(snap.decideUrl).toBeNull();
    expect(snap.commentSource).toBe("session");
  });

  it("is null when a listed result's body answers 503; the rest of the read stands", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => {
      if (call.method === "POST") return entered();
      if (call.url.endsWith("/results")) {
        return json({
          results: [
            { resultId: "demo_ok", receivedAt: "2026-12-07T09:00:00Z" },
            { resultId: "demo_item", receivedAt: "2026-12-07T10:00:00Z", owner: true },
          ],
        });
      }
      if (call.url.includes("/result/demo_item/")) return json({ error: "busy" }, { status: 503 });
      return json({ annotations: [{ id: "annotation:1", by: "person:Ann", body: "Readable" }] });
    });
    const snap = await openReview(SHARE);
    expect(snap.decideUrl).toBeNull();
    // As before this change: the publisher's readable comments still show, the failed one is skipped.
    expect(snap.publisherAccess).toBe(true);
    expect(snap.commentSource).toBe("publisher");
    expect(snap.publisherReadError).toBeNull();
    expect(snap.comments.map((c) => c.body)).toEqual(["Readable"]);
  });

  it.each([
    ["a JSON string", "temporarily unavailable"],
    ["an array", []],
    ["annotations that are not a list", { annotations: "none" }],
    ["an annotation that is not an object", { annotations: [17] }],
    ["a resolution that is not an object", { resolution: "approve" }],
  ])("is null when a listed result's body is %s", async (_, body) => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => {
      if (call.method === "POST") return entered();
      if (call.url.endsWith("/results")) {
        return json({
          results: [
            { resultId: "demo_ok", receivedAt: "2026-12-07T09:00:00Z" },
            { resultId: "demo_item", receivedAt: "2026-12-07T10:00:00Z", owner: true },
          ],
        });
      }
      if (call.url.includes("/result/demo_item/")) return json(body);
      return json({ annotations: [{ id: "annotation:1", by: "person:Ann", body: "Readable" }] });
    });
    const snap = await openReview(SHARE);
    expect(snap.decideUrl).toBeNull();
    expect(snap.commentSource).toBe("publisher");
    // A rejected body adds nothing: the valid sibling's comment is the only one.
    expect(snap.comments.map((c) => c.body)).toEqual(["Readable"]);
  });

  it("is null when a listed result's body is malformed", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => {
      if (call.method === "POST") return entered();
      if (call.url.endsWith("/results")) return json({ results: [{ resultId: "demo_item", receivedAt: "t", owner: true }] });
      return new Response("{not json", { headers: { "content-type": "application/json" } });
    });
    expect((await openReview(SHARE)).decideUrl).toBeNull();
  });

  it("is null when a listed result's request fails on the network", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    mockFetch((call) => {
      if (call.method === "POST") return entered();
      if (call.url.endsWith("/results")) return json({ results: [{ resultId: "demo_item", receivedAt: "t", owner: true }] });
      throw new TypeError("fetch failed");
    });
    expect((await openReview(SHARE)).decideUrl).toBeNull();
  });

  it("is null, even for the publisher, when the session is on another origin than the share link", async () => {
    const other = "https://other.example";
    await writeCredential(state.dir, other);
    const { openReview } = await loadRelay();
    mockFetch((call, i) => {
      if (i === 0) return json({ redirect: `${other}/` });
      return call.method === "POST" ? entered() : json({ results: [] });
    });
    const snap = await openReview(SHARE);
    expect(snap.publisherAccess).toBe(true);
    expect(snap.decideUrl).toBeNull();
  });

  it("shows a decision made on the page at the next refresh of the publisher read", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await loadRelay();
    let decided = false;
    const calls = mockFetch((call) => {
      if (call.method === "POST") return entered();
      if (call.url.endsWith("/results")) {
        return json({ results: decided ? [{ resultId: "r1", receivedAt: "2026-12-07T10:00:00Z", owner: true }] : [] });
      }
      return json({ resolution: { decision: "approve", reason: "Looks right", by: "person:Owner" } });
    });
    const before = await openReview(SHARE);
    expect(before.decision).toBeNull();
    expect(before.decideUrl).toBe(DECIDE);

    decided = true; // The owner pressed Approve on Review Web's Finish step.
    const after = await openReview(SHARE);
    expect(after.decision).toEqual({
      decision: "approve",
      reason: "Looks right",
      by: "Owner",
      at: "2026-12-07T10:00:00Z",
    });
    // The plugin only read: no request it made carried a decision.
    expect(calls.filter((c) => c.method !== "GET").every((c) => (c.body as { action?: string }).action === "enter"))
      .toBe(true);
  });
});

describe("DecideControl", () => {
  it("gives the owner one button that opens <shareUrl>#decide and nothing else", () => {
    const open = vi.fn();
    const { buttons, texts } = drawn(DecideControl({ look, snapshot: { shareUrl: SHARE, decideUrl: DECIDE }, open }));
    expect(buttons.map((b) => b.label)).toEqual(["Decide on the page"]);
    expect(texts).not.toContain(READER_NOTICE);
    buttons[0].onPress();
    expect(open).toHaveBeenCalledExactlyOnceWith(DECIDE);
  });

  it("shows a reader the notice and no button", () => {
    const open = vi.fn();
    const { buttons, texts } = drawn(DecideControl({ look, snapshot: { shareUrl: SHARE, decideUrl: null }, open }));
    expect(buttons).toHaveLength(0);
    expect(texts).toEqual([READER_NOTICE]);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ["a preselected choice", `${SHARE}#decide=approve`],
    ["a query", `${SHARE}?decide=approve`],
    ["another origin", "https://elsewhere.example/r/share_ONE#decide"],
    ["another review", `${ORIGIN}/r/share_TWO#decide`],
  ])("opens nothing for %s", (_, decideUrl) => {
    expect(decideTarget({ shareUrl: SHARE, decideUrl })).toBeNull();
  });
});
