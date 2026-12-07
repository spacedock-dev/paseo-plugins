// A cancel that lands while rr is still being looked up must never let that session run rr later. The
// lookup is held open here; everything else is the real session manager and the fake rr. Demo values only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ORIGIN, ev, installFakeRr } from "./fake-rr";
import { tempState } from "./helpers";

/** When armed, the next rr lookup waits until `release` is called. */
const gate = vi.hoisted(() => ({ armed: false, release: null as null | (() => void), entered: false }));
vi.mock("../server/publish", () => ({
  findRr: async () => {
    if (gate.armed) {
      gate.armed = false;
      gate.entered = true;
      await new Promise<void>((resolve) => (gate.release = resolve));
    }
    return process.env.PASEO_REVIEW_RR as string;
  },
}));

const { PairSessions } = await import("../server/pair");
type View = { state: string; sessionId: string };

let state: Awaited<ReturnType<typeof tempState>>;
let sessions: InstanceType<typeof PairSessions>;
beforeEach(async () => {
  state = await tempState();
  sessions = new PairSessions();
  gate.armed = false;
  gate.entered = false;
  gate.release = null;
});
afterEach(async () => {
  gate.release?.();
  sessions.dispose();
  await state.cleanup();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function watch(sessionId: string) {
  const views: View[] = [];
  sessions.watch(sessionId, DEMO_ORIGIN, (v) => views.push(v), new AbortController().signal);
  return views;
}

describe("a cancel during the rr lookup", () => {
  it("never spawns the cancelled session, so only one rr pair is ever alive", async () => {
    const rr = await installFakeRr(state.dir, {
      runs: [[{ out: ev.started() }, { hold: true }], [{ out: ev.started() }, { hold: true }]],
    });
    gate.armed = true;
    const a = await sessions.start(DEMO_ORIGIN);
    const aViews = watch(a.sessionId); // enters the held lookup
    await vi.waitFor(() => expect(gate.entered).toBe(true));
    expect(sessions.cancel(a.sessionId)).toEqual({ state: "cancelled" });
    expect(await rr.pids()).toEqual([]);

    // A new start for the same origin runs and reaches waiting while A's lookup is still held.
    const b = await sessions.start(DEMO_ORIGIN);
    expect(b.sessionId).not.toBe(a.sessionId);
    const bViews = watch(b.sessionId);
    await vi.waitFor(() => expect(bViews.at(-1)?.state).toBe("waiting"), { timeout: 5000 });
    expect(await rr.pids()).toHaveLength(1);

    // Now the old lookup returns: A must not run rr.
    gate.release?.();
    await new Promise((r) => setTimeout(r, 400));
    const pids = await rr.pids();
    expect(pids).toHaveLength(1);
    expect(pids.filter(alive)).toHaveLength(1);
    expect(aViews.at(-1)?.state).toBe("cancelled");
    expect(aViews.map((v) => v.state)).not.toContain("waiting");
  }, 10_000);

  it("F2: dispose during the lookup means rr never runs", async () => {
    const rr = await installFakeRr(state.dir, { runs: [[{ out: ev.started() }, { hold: true }]] });
    gate.armed = true;
    const a = await sessions.start(DEMO_ORIGIN);
    watch(a.sessionId);
    await vi.waitFor(() => expect(gate.entered).toBe(true));
    sessions.dispose();
    gate.release?.();
    await new Promise((r) => setTimeout(r, 400));
    expect(await rr.pids()).toEqual([]);
  });

  it("F5: unload during the status check's lookup means no status rr ever starts", async () => {
    const rr = await installFakeRr(state.dir, { runs: [[{ exit: 0 }]], status: { stdout: JSON.stringify({ state: "none" }) } });
    const a = await sessions.start(DEMO_ORIGIN);
    const views = watch(a.sessionId);
    await vi.waitFor(() => expect(views.at(-1)?.state).toBe("uncertain"), { timeout: 5000 });
    gate.armed = true;
    const checking = sessions.check(a.sessionId);
    await vi.waitFor(() => expect(gate.entered).toBe(true));
    sessions.dispose();
    gate.release?.();
    expect(await checking).toEqual({ state: "uncertain" });
    await new Promise((r) => setTimeout(r, 300));
    expect(await rr.statusPids()).toEqual([]);
    expect((await rr.calls()).filter((args) => args.includes("--status"))).toEqual([]);
  });
});
