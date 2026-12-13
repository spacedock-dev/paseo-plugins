import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewSnapshot } from "../shared/review";
import { enterAnswer, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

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
    cached: () => handlers.get("review.cached")!(input) as Promise<{ cached: boolean; snapshot: ReviewSnapshot | null }>,
  };
}

function room(version: number, read: Record<string, unknown> = {}) {
  return json(enterAnswer({ briefingId: "briefing:verify-v" + version }, { version, ...read }), { cookies: [roomCookie()] });
}
function submission(body: string) {
  return { receivedAt: "2026-12-01T10:00:00Z", annotations: [{ body, quote: "Ship on Monday", by: "person:Fixture" }] };
}
const publisherResult = { annotations: [{ id: "fixture-id", body: "Publisher comment", by: "person:Fixture" }], resolution: { decision: "approve", reason: "Fixture reason" } };
const list = () => json({ results: [{ resultId: "result:fixture", owner: true, receivedAt: "2026-12-01T10:00:00Z" }] });

function gate() {
  let open!: () => void;
  const pending = new Promise<void>((resolve) => { open = resolve; });
  return { pending, open };
}

it("replaced guest session cannot read the old guest's session-private comments", async () => {
  mockFetch(() => room(1, { submissions: [submission("Guest-only comment")] }));
  const old = await boot();
  await old.open();
  expect((await old.cached()).snapshot?.comments.length).toBe(1);
  await writeFile(join(state.dir, "paseo-spacedock-review", "sessions.json"), JSON.stringify({
    [SHARE]: { cookie: "relay_room_session=fixture-replacement", csrf: "fake-replacement" },
  }));
  const replacement = await boot();
  const calls = mockFetch(() => { throw new Error("Network held"); });
  const hit = await replacement.cached();
  expect(calls.length).toBe(0);
  expect(hit.cached).toBe(false);
});

it("a transient partial publisher read preserves the last complete snapshot", async () => {
  await writeCredential(state.dir, ORIGIN);
  let partial = false;
  mockFetch((call) => {
    if (call.url.endsWith("/result.json")) return partial ? json({}, { status: 503 }) : json(publisherResult);
    if (call.url.endsWith("/results")) return list();
    return room(1);
  });
  const app = await boot();
  expect((await app.open()).comments.length).toBe(1);
  partial = true;
  expect((await app.open()).publisherIncomplete).toBe(true);
  expect((await app.cached()).snapshot?.comments.length).toBe(1);
});

it("old publisher response is never stored as a newly paired device's", async () => {
  await writeCredential(state.dir, ORIGIN, { deviceId: "fixture_old", secret: "fake_old" });
  const fetched = gate();
  const reply = gate();
  mockFetch(async (call) => {
    if (call.url.endsWith("/result.json")) {
      fetched.open();
      await reply.pending;
      return json(publisherResult);
    }
    if (call.url.endsWith("/results")) return list();
    return room(1);
  });
  const app = await boot();
  const old = app.open();
  await fetched.pending;
  await writeCredential(state.dir, ORIGIN, { deviceId: "fixture_new", secret: "fake_new" });
  reply.open();
  await old;
  expect((await app.cached()).snapshot?.comments.length ?? 0).toBe(0);
});

it("an older version completing after a newer version cannot regress the file", async () => {
  const fetched = gate();
  const reply = gate();
  mockFetch(async (_call, index) => {
    if (index !== 0) return room(2);
    fetched.open();
    await reply.pending;
    return room(1);
  });
  const app = await boot();
  const slow = app.open();
  await fetched.pending;
  expect((await app.open()).version).toBe(2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  reply.open();
  await slow;
  expect((await app.cached()).snapshot?.version).toBe(2);
});

it("the pinned ROOM_EXPIRED response purges the cache", async () => {
  mockFetch(() => room(1));
  const app = await boot();
  await app.open();
  mockFetch(() => json({ code: "ROOM_EXPIRED", error: "this room is past its date" }, { status: 410 }));
  await expect(app.open()).rejects.toThrow();
  expect((await app.cached()).cached).toBe(false);
});

it("failed guest peer refresh preserves the last complete comment view", async () => {
  let fail = false;
  mockFetch((call) => {
    if ((call.body as { action?: string }).action === "reviewer-feedback") {
      return fail ? json({}, { status: 503 }) : json({ feedback: [{ id: "peer-1", body: "C2", by: "person:Fixture" }] });
    }
    return room(1, { feedbackSharing: { peersAvailable: true }, submissions: [submission("C1")] });
  });
  const app = await boot();
  expect((await app.open()).comments.length).toBe(2);
  fail = true;
  expect((await app.open()).comments.length).toBe(1);
  expect((await app.cached()).snapshot?.comments.length).toBe(2);
});
