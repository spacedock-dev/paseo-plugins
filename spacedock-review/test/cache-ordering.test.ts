// Reads, stores and purges of one review's stored copy are tied to the identity the read began under and
// ordered against each other: a pairing or a replaced session in between, a lost publisher access or a
// refusal, each decides what a late write may leave on disk. Every name and comment here is demo data.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewSnapshot } from "../shared/review";
import { enterAnswer, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

const fsGate = vi.hoisted(() => ({ target: null as string | null, entering: () => {}, wait: Promise.resolve() }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (fsGate.target && String(args[1]).includes(fsGate.target)) {
        fsGate.target = null;
        fsGate.entering();
        await fsGate.wait;
      }
      return fs.rename(...args);
    },
  };
});

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => { state = await tempState(); });
afterEach(async () => { await state.cleanup(); });
type Handler = (input: { shareUrl: string }) => Promise<unknown>;
async function boot() {
  vi.resetModules();
  const handlers = new Map<string, Handler>();
  const { default: contribute } = await import("../index.server");
  contribute({ handle: (rpc: { name: string }, fn: Handler) => handlers.set(rpc.name, fn), addHook: () => {} } as never);
  const input = { shareUrl: SHARE };
  return {
    open: () => handlers.get("review.open")!(input) as Promise<ReviewSnapshot>,
    cached: () => handlers.get("review.cached")!(input) as Promise<{ cached: boolean; snapshot: ReviewSnapshot | null; identity: string | null }>,
  };
}

function holdRename(target: string) {
  let release!: () => void;
  fsGate.target = target;
  fsGate.wait = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { fsGate.entering = resolve; });
  return { reached, release };
}

function guest(cookie: string, version: number, privateComment?: string) {
  return json(enterAnswer({ briefingId: "briefing:fixture-v" + version }, {
    version,
    submissions: privateComment ? [{ annotations: [{ body: privateComment, quote: "Fixture" }] }] : [],
  }), { cookies: [roomCookie(cookie)] });
}

const publisherResult = { annotations: [{ id: "fixture-id", body: "Publisher comment", by: "person:Fixture" }] };
const listing = () => json({ results: [{ resultId: "result:fixture", owner: true, receivedAt: "2026-12-01T10:00:00Z" }] });
function gate() {
  let open!: () => void;
  const pending = new Promise<void>((resolve) => { open = resolve; });
  return { pending, open };
}

it("overlapping guest enters keep the first guest's comments out of the replacement session's copy", async () => {
  const app = await boot();
  mockFetch(() => guest("session-a", 2, "A-only fixture comment"));
  const hold = holdRename("sessions.json");
  const old = app.open();
  await hold.reached;
  try {
    mockFetch(() => guest("session-b", 1));
    expect((await app.open()).comments).toHaveLength(0);
    expect((await app.cached()).snapshot?.comments).toHaveLength(0);
  } finally {
    hold.release();
    await old;
  }
  expect((await app.cached()).snapshot?.comments.map((comment) => comment.body) ?? []).not.toContain("A-only fixture comment");
});

it("a refusal wins when an older snapshot rename is already pending", async () => {
  const app = await boot();
  mockFetch(() => guest("session-a", 1));
  await app.open();
  const hold = holdRename("/snapshots/");
  mockFetch(() => guest("session-a", 2));
  const old = app.open();
  await hold.reached;
  try {
    mockFetch(() => json({ code: "ROOM_EXPIRED" }, { status: 410 }));
    await expect(app.open()).rejects.toThrow();
    expect((await app.cached()).cached).toBe(false);
  } finally {
    hold.release();
    await old;
  }
  expect((await app.cached()).cached).toBe(false);
});

it("a publisher read begun before a pairing change returns and stores nothing of the old device", async () => {
  await writeCredential(state.dir, ORIGIN, { deviceId: "fixture_old", secret: "fake_old" });
  const fetched = gate();
  const reply = gate();
  mockFetch(async (call) => {
    if (call.url.endsWith("/result.json")) {
      fetched.open();
      await reply.pending;
      return json(publisherResult);
    }
    if (call.url.endsWith("/results")) return listing();
    return guest("session-a", 1);
  });
  const app = await boot();
  const old = app.open();
  await fetched.pending;
  const beforePairing = (await app.cached()).identity;
  await writeCredential(state.dir, ORIGIN, { deviceId: "fixture_new", secret: "fake_new" });
  const before = await app.cached();
  expect(before.cached).toBe(false);
  reply.open();
  expect((await old).comments).toHaveLength(0);
  expect((await app.cached()).snapshot?.comments ?? []).toHaveLength(0);
  expect(before.identity).not.toBe(beforePairing);
});

it("a read that finds the publisher's access gone drops the publisher's stored comments even when the peer read fails", async () => {
  await writeCredential(state.dir, ORIGIN);
  let lostAccess = false;
  mockFetch((call) => {
    if (call.url.endsWith("/result.json")) return json(publisherResult);
    if (call.url.endsWith("/results")) return lostAccess ? json({}, { status: 403 }) : listing();
    if ((call.body as { action?: string }).action === "reviewer-feedback") return json({}, { status: 503 });
    return json(enterAnswer({ briefingId: "briefing:fixture-v1" }, { version: 1, feedbackSharing: { peersAvailable: true } }), { cookies: [roomCookie()] });
  });
  const app = await boot();
  expect((await app.open()).comments).toHaveLength(1);
  expect((await app.cached()).snapshot?.comments).toHaveLength(1);
  lostAccess = true;
  expect((await app.open()).publisherAccess).toBe(false);
  expect((await app.cached()).snapshot?.comments ?? []).toHaveLength(0);
});
