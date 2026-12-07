// Pairing from the plugin, against a fake rr that prints the placeholder JSON events. Demo values only:
// code ABCD-1234, link https://review.example/pair/demo, account demo@example.com.
import { readFile } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockSession,
  describePair,
  MAX_TIMER_MS,
  offersNewLink,
  openPairLink,
  pairedLine,
  retryDelay,
  timerStep,
} from "../client/pair-view";
import { PAIR_TIMING, PairError, PairSessions } from "../server/pair";
import { flushPairCards, PAIR_TOOL_TEXT, pairTool } from "../server/pair-tool";
import { pairedOrigins } from "../server/relay";
import { PAIR_EVENT_NAMES, pairArgs, parsePairLine, startsPairing, statusArgs } from "../server/rr-pair-events";
import { pairCardSchema, type PairOverview, type PairView } from "../shared/pair";
import { DEMO_CODE, DEMO_EMAIL, DEMO_LINK, DEMO_ORIGIN, ev, installFakeRr, type Scenario } from "./fake-rr";
import { tempState } from "./helpers";

let state: Awaited<ReturnType<typeof tempState>>;
let sessions: PairSessions;
let output: string[];

beforeEach(async () => {
  state = await tempState();
  sessions = new PairSessions();
  output = [];
  const record = (...args: unknown[]) => output.push(args.map(String).join(" "));
  for (const level of ["log", "warn", "error", "info", "debug", "trace"] as const) {
    vi.spyOn(console, level).mockImplementation(record);
  }
});
afterEach(async () => {
  sessions.dispose();
  vi.restoreAllMocks();
  await state.cleanup();
});

/** Watches a session; `until` resolves with the first view that matches. */
function watch(sessionId: string, origin = DEMO_ORIGIN) {
  const views: PairView[] = [];
  const waiters: Array<{ test: (v: PairView) => boolean; resolve: (v: PairView) => void }> = [];
  const abort = new AbortController();
  sessions.watch(
    sessionId,
    origin,
    (view) => {
      views.push(view);
      for (const w of [...waiters]) {
        if (w.test(view)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(view);
        }
      }
    },
    abort.signal,
  );
  const until = (test: (v: PairView) => boolean, ms = 5000) =>
    new Promise<PairView>((resolve, reject) => {
      const seen = views.find(test);
      if (seen) return resolve(seen);
      const timer = setTimeout(() => reject(new Error(`timed out; saw ${views.map((v) => v.state).join(",")}`)), ms);
      waiters.push({ test, resolve: (v) => (clearTimeout(timer), resolve(v)) });
    });
  return { views, until, last: () => views.at(-1)!, stop: () => abort.abort() };
}

const state_ = (s: PairView["state"]) => (v: PairView) => v.state === s;
const gate = (name: string) => join(state.dir, name);
const open = (name: string) => writeFile(gate(name), "");

async function fake(scenario: Scenario) {
  return installFakeRr(state.dir, scenario);
}

describe("case 1: start from the agent tool or Home; the agent sees no code and no link", () => {
  it("returns a fixed sentence, and the row holds only { sessionId, origin }", async () => {
    await fake({ runs: [[{ out: ev.started() }, { hold: true }]] });
    const tool = pairTool(sessions);
    const result = await tool.execute({ origin: DEMO_ORIGIN }, { agent: { id: "agent-1" } } as never);
    expect(result).toEqual({ text: PAIR_TOOL_TEXT, structuredContent: { shown: true } });
    const rows: unknown[] = [];
    await flushPairCards("agent-1", async (row) => rows.push(row));
    expect(rows).toHaveLength(1);
    const row = rows[0] as { kind: string; data: Record<string, unknown> };
    expect(row.kind).toBe("spacedock-review-pair");
    expect(Object.keys(row.data).sort()).toEqual(["origin", "sessionId"]);
    expect(pairCardSchema.parse(row.data)).toEqual(row.data);
    expect(row.data.origin).toBe(DEMO_ORIGIN);

    // Once rr has printed the code and link, neither the result nor the row has them.
    const w = watch(row.data.sessionId as string);
    const waiting = await w.until(state_("waiting"));
    expect(waiting.code).toBe(DEMO_CODE);
    for (const text of [JSON.stringify(result), JSON.stringify(rows), output.join("\n")]) {
      expect(text).not.toContain(DEMO_CODE);
      expect(text).not.toContain(DEMO_LINK);
      expect(text).not.toContain("/pair/");
    }
  });

  it("Home's start (pair.start) answers only ids, and rr runs only once a client watches", async () => {
    const rr = await fake({ runs: [[{ out: ev.started() }, { hold: true }]] });
    const started = await sessions.start(DEMO_ORIGIN);
    expect(Object.keys(started).sort()).toEqual(["origin", "reused", "sessionId"]);
    expect(started.sessionId).toMatch(/^ps_/);
    expect(await rr.calls()).toEqual([]);
    const w = watch(started.sessionId);
    await w.until(state_("waiting"));
    expect(await rr.calls()).toEqual([pairArgs(DEMO_ORIGIN)]);
  });

  it("refuses an origin that is not https", async () => {
    await expect(sessions.start("http://review.example")).rejects.toThrow(PairError);
    const result = await pairTool(sessions).execute({ origin: "nope" }, { agent: { id: "a" } } as never);
    expect(result).toMatchObject({ isError: true });
  });
});

describe("case 2: the card shows the code; the link only opens the browser", () => {
  it("shows ABCD-1234 and opens exactly the link, on the session's origin", async () => {
    await fake({ runs: [[{ out: ev.started() }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("waiting"));
    const display = describePair(view);
    expect(display.code).toBe(DEMO_CODE);
    expect(display.actions).toEqual(["open", "cancel"]);
    expect(display.hint).toMatch(/Ends in about 9 min/);
    // The link is never text the card shows.
    expect(JSON.stringify(display)).not.toContain(DEMO_LINK);
    const opener = vi.fn(async (_url: string) => {});
    expect(openPairLink(view, opener)).toBe(true);
    expect(opener).toHaveBeenCalledExactlyOnceWith(DEMO_LINK);
    expect(new URL(opener.mock.calls[0][0]).origin).toBe(view.origin);
  });

  it("opens nothing when the link is on another origin", () => {
    const opener = vi.fn(async (_url: string) => {});
    const base = { sessionId: "ps_x", origin: DEMO_ORIGIN, state: "waiting" as const, code: DEMO_CODE };
    expect(openPairLink({ ...base, link: "https://evil.example/pair/demo" }, opener)).toBe(false);
    expect(openPairLink({ ...base, link: "http://review.example/pair/demo" }, opener)).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it("the server drops a started event whose link is off-origin, and shows no code", async () => {
    await fake({ runs: [[{ out: ev.started("https://evil.example/pair/demo") }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("uncertain"));
    expect(view.notice).toBe("rr gave an unexpected address; nothing was opened.");
    expect(view.code).toBeUndefined();
    expect(view.link).toBeUndefined();
  });
});

describe("case 3: paired shows the account on the card, Home and the paired list", () => {
  it("reads Paired as demo@example.com with no agent action", async () => {
    await fake({
      runs: [[{ out: ev.started() }, { waitFile: gate("press") }, { credential: DEMO_ORIGIN }, { out: ev.paired() }, { exit: 0 }]],
    });
    const overviews: PairOverview[] = [];
    const abort = new AbortController();
    sessions.watchOverview((o) => overviews.push(o), abort.signal);
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("waiting"));
    await open("press"); // the person pressed Pair in the browser
    const paired = await w.until(state_("paired"));
    expect(paired.account).toBe(DEMO_EMAIL);
    expect(paired.code).toBeUndefined();
    expect(paired.link).toBeUndefined();
    // Card.
    expect(describePair(paired).status).toBe("Paired as demo@example.com on review.example");
    expect(describePair(paired).actions).toEqual(["home"]);
    // Home: the live block shows the same view; the overview carries the account.
    const overview = overviews.at(-1)!;
    expect(overview.current?.sessionId).toBe(sessionId);
    expect(overview.accounts).toEqual([{ origin: DEMO_ORIGIN, email: DEMO_EMAIL }]);
    // The paired-origins list, read from rr's credential folder as always.
    const list = await pairedOrigins();
    expect(list).toContain(DEMO_ORIGIN);
    expect(pairedLine(list, overview.accounts)).toBe("This computer · paired with review.example as demo@example.com");
    expect(JSON.stringify(overviews)).not.toContain(DEMO_CODE);
    abort.abort();
  });

  it("a computer already paired gets no code and no rr run", async () => {
    const rr = await fake({ runs: [] });
    await installCredential(DEMO_ORIGIN);
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("already_paired"));
    expect(describePair(view).status).toBe("This computer is already paired with review.example.");
    expect(await rr.calls()).toEqual([]);
  });
});

async function installCredential(origin: string) {
  const { writeCredential } = await import("./helpers");
  await writeCredential(state.dir, origin);
}

describe("case 4 (still usable): a pending request keeps the same link, and no new one is offered", () => {
  it("keeps the first link when rr reports the request pending", async () => {
    await fake({
      runs: [
        [
          { out: ev.started() },
          { waitFile: gate("again") },
          { out: ev.pending({ link: "https://review.example/pair/other", code: "ZZZZ-9999" }) },
          { out: ev.pending() },
          { hold: true },
        ],
      ],
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("waiting"));
    const before = w.views.length;
    await open("again");
    await vi.waitFor(() => expect(w.views.length).toBeGreaterThanOrEqual(before + 2));
    for (const view of w.views.slice(before)) {
      expect(view.state).toBe("waiting");
      expect(view.link).toBe(DEMO_LINK);
      expect(view.code).toBe(DEMO_CODE);
      expect(describePair(view).actions).not.toContain("again");
      expect(offersNewLink(view)).toBe(false);
    }
  });

  it("a pending request rr gives no link for says so and offers only Check again", async () => {
    await fake({ runs: [[{ out: ev.pending({ expires_at: "2026-12-07T10:42:00Z" }) }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("pending"));
    const display = describePair(view);
    expect(display.status).toMatch(/still open until \d\d:\d\d/);
    expect(display.actions).toEqual(["check"]);
    await expect(sessions.again(sessionId)).rejects.toThrow(PairError);
  });
});

describe("case 5 (confirmed ended): Get a new link appears only after expired or cancelled", () => {
  for (const [name, line] of [
    ["expired", ev.expired()],
    ["cancelled", ev.cancelled()],
  ] as const) {
    it(`after ${name}, Get a new link starts a new session`, async () => {
      const rr = await fake({
        runs: [
          [{ out: ev.started() }, { waitFile: gate("end") }, { out: line }, { exit: 0 }],
          [{ out: ev.started(DEMO_LINK, "WXYZ-5678") }, { hold: true }],
        ],
      });
      const { sessionId } = await sessions.start(DEMO_ORIGIN);
      const w = watch(sessionId);
      const waiting = await w.until(state_("waiting"));
      expect(describePair(waiting).actions).not.toContain("again");
      await expect(sessions.again(sessionId)).rejects.toThrow("only once the last one has ended");
      await open("end");
      const ended = await w.until(state_(name));
      expect(describePair(ended).actions).toEqual(["again"]);
      expect(ended.code).toBeUndefined();

      const next = await sessions.again(sessionId);
      expect(next.sessionId).not.toBe(sessionId);
      // The old card follows the new session.
      await w.until((v) => v.nextSessionId === next.sessionId);
      const second = await watch(next.sessionId).until(state_("waiting"));
      expect(second.code).toBe("WXYZ-5678");
      expect((await rr.calls()).filter(startsPairing)).toHaveLength(2);
    });
  }

  it("Cancel on the card asks rr to cancel; rr's confirmation makes it cancelled", async () => {
    await fake({ runs: [[{ out: ev.started() }, { hold: true }]], onTerm: [ev.cancelled()] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("waiting"));
    sessions.cancel(sessionId);
    await w.until(state_("cancelled"));
  });

  it("Cancel that rr does not confirm is uncertain, not cancelled", async () => {
    await fake({ runs: [[{ out: ev.started() }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("waiting"));
    sessions.cancel(sessionId);
    const view = await w.until(state_("uncertain"));
    expect(describePair(view).actions).toEqual(["check"]);
  });
});

describe("case 6 (uncertain): rr exits without a final event; only Check again, read-only", () => {
  it("shows Check again only, and the check never starts a pairing", async () => {
    const rr = await fake({
      runs: [[{ out: ev.started() }, { err: `note: ${DEMO_LINK} ${DEMO_CODE}` }, { exit: 3 }]],
      status: { stdout: JSON.stringify({ state: "none" }) },
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    const uncertain = await w.until(state_("uncertain"));
    const display = describePair(uncertain);
    expect(display.actions).toEqual(["check"]);
    expect(display.status).toBe("Not sure whether this computer was paired.");
    expect(uncertain.code).toBeUndefined();
    await expect(sessions.again(sessionId)).rejects.toThrow(PairError);
    // A second start hands back the same uncertain session: no resubmit.
    expect((await sessions.start(DEMO_ORIGIN)).sessionId).toBe(sessionId);

    const callsBefore = (await rr.calls()).length;
    expect(await sessions.check(sessionId)).toEqual({ state: "ended" });
    const after = (await rr.calls()).slice(callsBefore);
    expect(after).toEqual([statusArgs(DEMO_ORIGIN)]);
    expect(after.some(startsPairing)).toBe(false);
    expect(w.views.some((v) => v.state === "checking")).toBe(true);
    expect(describePair(w.last()).actions).toEqual(["again"]);
  });

  it("a check that finds the request still usable returns to the same link", async () => {
    await fake({
      runs: [[{ out: ev.started() }, { exit: 0 }]],
      status: { stdout: JSON.stringify({ state: "pending", usable: true, expires_at: "2026-12-07T10:42:00Z" }) },
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("uncertain"));
    expect(await sessions.check(sessionId)).toEqual({ state: "waiting" });
    expect(w.last().link).toBe(DEMO_LINK);
    expect(describePair(w.last()).actions).toEqual(["open", "cancel"]);
  });

  it("a check that finds this computer paired shows it paired", async () => {
    await fake({
      runs: [[{ exit: 0 }]],
      status: { stdout: JSON.stringify({ state: "paired", account: { email: DEMO_EMAIL } }) },
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("uncertain"));
    await sessions.check(sessionId);
    expect(describePair(w.last()).status).toBe("Paired as demo@example.com on review.example");
  });

  it("a check that fails stays uncertain and starts nothing", async () => {
    const rr = await fake({ runs: [[{ exit: 0 }]], status: { stdout: "", exit: 2 } });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("uncertain"));
    expect(await sessions.check(sessionId)).toEqual({ state: "uncertain" });
    expect(w.last().notice).toBe("Could not check. Nothing new was started.");
    expect((await rr.calls()).filter(startsPairing)).toHaveLength(1);
  });

  it("an unknown event is uncertain too", async () => {
    await fake({ runs: [[{ out: JSON.stringify({ event: "pair.something_new" }) }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    await watch(sessionId).until(state_("uncertain"));
  });

  it("after a daemon restart a card's session is uncertain, never restarted", async () => {
    const rr = await fake({ runs: [] });
    const w = watch("ps_from_before_restart");
    const view = await w.until(state_("uncertain"));
    expect(view.notice).toBe("This pairing request is no longer tracked here.");
    expect(await rr.calls()).toEqual([]);
  });
});

describe("case 7: the server refuses a second start while a session is live", () => {
  it("two starts share one session and one rr run", async () => {
    const rr = await fake({ runs: [[{ out: ev.started() }, { hold: true }]] });
    const [a, b] = await Promise.all([sessions.start(DEMO_ORIGIN), sessions.start(DEMO_ORIGIN)]);
    expect(b.sessionId).toBe(a.sessionId);
    const w = watch(a.sessionId);
    await w.until(state_("waiting"));
    const c = await sessions.start(DEMO_ORIGIN);
    expect(c).toEqual({ sessionId: a.sessionId, origin: DEMO_ORIGIN, reused: true });
    watch(c.sessionId);
    await new Promise((r) => setTimeout(r, 100));
    expect((await rr.calls()).filter(startsPairing)).toHaveLength(1);
    await expect(sessions.again(a.sessionId)).rejects.toThrow(PairError);
  });

  it("two agents asking get one card each for the same session", async () => {
    await fake({ runs: [[{ hold: true }]] });
    const tool = pairTool(sessions);
    await tool.execute({ origin: DEMO_ORIGIN }, { agent: { id: "a1" } } as never);
    await tool.execute({ origin: DEMO_ORIGIN }, { agent: { id: "a2" } } as never);
    const rows: Array<{ data: { sessionId: string } }> = [];
    await flushPairCards("a1", async (row) => rows.push(row));
    await flushPairCards("a2", async (row) => rows.push(row));
    expect(rows[0].data.sessionId).toBe(rows[1].data.sessionId);
  });
});

describe("case 8: event names live in one adapter module, marked as placeholders", () => {
  it("the adapter is the only file that names the events or the rr pair argv", async () => {
    const adapter = await readFile(join(__dirname, "..", "server", "rr-pair-events.ts"), "utf8");
    expect(adapter).toMatch(/PLACEHOLDER/);
    const others = ["server/pair.ts", "server/pair-tool.ts", "shared/pair.ts", "client/pair-view.ts", "client/pair-card.tsx"];
    for (const file of others) {
      const text = await readFile(join(__dirname, "..", file), "utf8");
      for (const name of Object.values(PAIR_EVENT_NAMES)) expect(text, file).not.toContain(`"${name}"`);
      expect(text, file).not.toContain('"--json"');
      expect(text, file).not.toContain('"--status"');
    }
  });

  it("parses each placeholder event and ignores non-JSON text", () => {
    expect(parsePairLine(ev.started())).toMatchObject({ type: "started", link: DEMO_LINK, code: DEMO_CODE });
    expect(parsePairLine(ev.paired())).toEqual({ type: "paired", account: { email: DEMO_EMAIL, name: "Demo" } });
    expect(parsePairLine(ev.expired())).toEqual({ type: "expired" });
    expect(parsePairLine(ev.cancelled())).toEqual({ type: "cancelled" });
    expect(parsePairLine(`Open ${DEMO_LINK} and enter ${DEMO_CODE}`)).toBeNull();
    expect(parsePairLine(JSON.stringify({ event: PAIR_EVENT_NAMES.refused, created: false, retry_after: 30 }))).toEqual({
      type: "refused",
      retryAfterSeconds: 30,
    });
    // A refusal that does not say nothing was created is not trusted as one.
    expect(parsePairLine(JSON.stringify({ event: PAIR_EVENT_NAMES.refused }))).toEqual({ type: "unknown" });
  });
});

describe("hygiene: nothing from rr is logged", () => {
  it("prints nothing, even when rr writes the code and link to stdout text and stderr", async () => {
    await fake({
      runs: [[{ out: `Open ${DEMO_LINK} and check ${DEMO_CODE}` }, { err: `${DEMO_LINK} ${DEMO_CODE}` }, { out: ev.started() }, { exit: 9 }]],
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("uncertain"));
    expect(output).toEqual([]);
    // Errors the plugin builds carry neither.
    const errors = await Promise.allSettled([sessions.again(sessionId), sessions.again("ps_unknown")]);
    for (const e of errors) expect(JSON.stringify(e) + String((e as PromiseRejectedResult).reason)).not.toMatch(/ABCD-1234|pair\/demo/);
  });
});

/** True while a process with this PID exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("fix round 1: rr is gone after every final event and when uncertain", () => {
  const finals: Array<[string, string, PairView["state"]]> = [
    ["paired", ev.paired(), "paired"],
    ["expired", ev.expired(), "expired"],
    ["cancelled", ev.cancelled(), "cancelled"],
    ["an unknown event (uncertain)", JSON.stringify({ event: "pair.something_new" }), "uncertain"],
  ];
  for (const [name, line, final] of finals) {
    it(`stops a still-running rr after ${name}`, async () => {
      const rr = await fake({ runs: [[{ out: ev.started() }, { waitFile: gate("go") }, { out: line }, { hold: true }]] });
      const { sessionId } = await sessions.start(DEMO_ORIGIN);
      const w = watch(sessionId);
      await w.until(state_("waiting"));
      const [pid] = await rr.pids();
      expect(alive(pid)).toBe(true);
      await open("go");
      await w.until(state_(final));
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 1500 });
    });
  }

  it("uses SIGKILL when rr ignores SIGTERM", async () => {
    const rr = await fake({ runs: [[{ out: ev.started() }, { out: ev.expired() }, { hold: true }]], ignoreTerm: true });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    await watch(sessionId).until(state_("expired"));
    const [pid] = await rr.pids();
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 4000 });
  });

  it("a new link starts only once the old rr is gone", async () => {
    const rr = await fake({
      runs: [[{ out: ev.started() }, { out: ev.expired() }, { hold: true }], [{ out: ev.started() }, { hold: true }]],
      ignoreTerm: true,
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    await watch(sessionId).until(state_("expired"));
    const [oldPid] = await rr.pids();
    const next = await sessions.again(sessionId);
    expect(alive(oldPid)).toBe(false);
    await watch(next.sessionId).until(state_("waiting"));
    const pids = await rr.pids();
    expect(pids).toHaveLength(2);
    expect(alive(oldPid)).toBe(false);
  }, 10_000);
});

describe("fix round 1: the first final event wins", () => {
  it("expired, then paired: the card stays expired and claims no account", async () => {
    await fake({ runs: [[{ out: ev.started() }, { out: ev.expired() }, { out: ev.paired("late@example.test") }, { exit: 0 }]] });
    const overviews: PairOverview[] = [];
    const abort = new AbortController();
    sessions.watchOverview((o) => overviews.push(o), abort.signal);
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("expired"));
    await new Promise((r) => setTimeout(r, 300));
    expect(w.views.map((v) => v.state)).not.toContain("paired");
    expect(w.last().state).toBe("expired");
    expect(w.last().account).toBeUndefined();
    expect(JSON.stringify(overviews)).not.toContain("late@example.test");
    expect(describePair(w.last()).actions).toEqual(["again"]);
    abort.abort();
  });

  it("paired, then expired: the card stays paired", async () => {
    await fake({ runs: [[{ out: ev.started() }, { credential: DEMO_ORIGIN }, { out: ev.paired() }, { out: ev.expired() }, { exit: 0 }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("paired"));
    await new Promise((r) => setTimeout(r, 300));
    expect(w.views.map((v) => v.state)).not.toContain("expired");
    expect(w.last()).toMatchObject({ state: "paired", account: DEMO_EMAIL });
  });
});

describe("verify fix round 2: never two rr pair runs for one origin at once", () => {
  it("a start right after a final event waits until the old rr has exited", async () => {
    const rr = await fake({
      runs: [
        [{ out: ev.started() }, { waitFile: gate("go") }, { out: ev.cancelled() }, { hold: true }],
        [{ out: ev.started(DEMO_LINK, "WXYZ-5678") }, { hold: true }],
      ],
      ignoreTerm: true,
    });
    const first = await sessions.start(DEMO_ORIGIN);
    const a = watch(first.sessionId);
    await a.until(state_("waiting"));
    const [oldPid] = await rr.pids();
    await open("go");
    await a.until(state_("cancelled"));
    expect(alive(oldPid)).toBe(true); // rr A ignores SIGTERM and still runs
    // Ordinary starts at once, as from the tool, the card or Home; concurrent ones share one session.
    const [b1, b2] = await Promise.all([sessions.start(DEMO_ORIGIN), sessions.start(DEMO_ORIGIN)]);
    expect(b2.sessionId).toBe(b1.sessionId);
    expect(b1.sessionId).not.toBe(first.sessionId);
    const b = watch(b1.sessionId);
    watch(b1.sessionId);
    const waiting = await b.until(state_("waiting"));
    expect(waiting.code).toBe("WXYZ-5678");
    const pids = await rr.pids();
    expect(pids).toHaveLength(2);
    expect(pids.filter(alive)).toEqual([pids[1]]);
  }, 10_000);

  it("Cancel while the new run waits for the old one starts nothing", async () => {
    const rr = await fake({
      runs: [[{ out: ev.started() }, { out: ev.expired() }, { hold: true }], [{ out: ev.started() }, { hold: true }]],
      ignoreTerm: true,
    });
    const first = await sessions.start(DEMO_ORIGIN);
    await watch(first.sessionId).until(state_("expired"));
    const next = await sessions.start(DEMO_ORIGIN);
    const w = watch(next.sessionId);
    expect(sessions.cancel(next.sessionId)).toEqual({ state: "cancelled" });
    await vi.waitFor(() => expect(rr.pids().then((p) => p.filter(alive))).resolves.toEqual([]), { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(await rr.pids()).toHaveLength(1);
    expect(w.last().state).toBe("cancelled");
  }, 10_000);
});

describe("review fix round 1", () => {
  const saved = { ...PAIR_TIMING };
  beforeEach(() => {
    PAIR_TIMING.killGraceMs = 200;
    PAIR_TIMING.statusTimeoutMs = 300;
  });
  afterEach(() => {
    Object.assign(PAIR_TIMING, saved);
  });

  it("F1: a paired result reached during a check is not reversed by the check's older answer", async () => {
    await fake({
      runs: [[{ out: ev.pending() }, { waitFile: gate("press") }, { credential: DEMO_ORIGIN }, { out: ev.paired() }, { hold: true }]],
      status: { stdout: JSON.stringify({ state: "none" }), waitFile: gate("status") },
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("pending"));
    const checking = sessions.check(sessionId);
    await w.until(state_("checking"));
    await open("press"); // the person finishes pairing while the check runs
    await w.until(state_("paired"));
    await open("status"); // the check now answers "none", from before the pairing
    expect(await checking).toEqual({ state: "paired" });
    await new Promise((r) => setTimeout(r, 100));
    expect(w.last()).toMatchObject({ state: "paired", account: DEMO_EMAIL });
    expect(w.views.map((v) => v.state)).not.toContain("ended");
  });

  it("F3: restored cards that forward never block a new link, and nothing forwards in a cycle", async () => {
    const rr = await fake({ runs: [[{ out: ev.started() }, { hold: true }]], status: { stdout: JSON.stringify({ state: "none" }) } });
    const a = watch("ps_restored_a");
    const b = watch("ps_restored_b");
    await a.until(state_("uncertain"));
    expect(b.last().nextSessionId).toBe("ps_restored_a");
    expect(await sessions.check("ps_restored_a")).toEqual({ state: "ended" });
    const next = await sessions.again("ps_restored_a");
    expect(next.sessionId).not.toBe("ps_restored_a");
    expect(next.sessionId).not.toBe("ps_restored_b");
    const c = watch(next.sessionId);
    await c.until(state_("waiting"));
    expect(c.last().nextSessionId).toBeUndefined();
    expect((await rr.calls()).filter(startsPairing)).toHaveLength(1);
    // A start now reuses the new session, not a forwarding one.
    expect((await sessions.start(DEMO_ORIGIN)).sessionId).toBe(next.sessionId);
  });

  it("F4: Cancel on an rr that ignores SIGTERM kills it and ends uncertain, not waiting forever", async () => {
    const rr = await fake({ runs: [[{ out: ev.started() }, { hold: true }]], ignoreTerm: true });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("waiting"));
    const [pid] = await rr.pids();
    sessions.cancel(sessionId);
    const view = await w.until(state_("uncertain"), 3000);
    expect(view.code).toBeUndefined();
    expect(alive(pid)).toBe(false);
    expect(w.views.map((v) => v.state)).not.toContain("cancelled");
  });

  it("F5: a status check that ignores SIGTERM is killed at its timeout", async () => {
    const rr = await fake({
      runs: [[{ exit: 0 }]],
      status: { stdout: JSON.stringify({ state: "none" }), waitFile: gate("never") },
      ignoreTerm: true,
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const w = watch(sessionId);
    await w.until(state_("uncertain"));
    const result = await Promise.race([
      sessions.check(sessionId),
      new Promise((r) => setTimeout(() => r("still pending"), 3000)),
    ]);
    expect(result).toEqual({ state: "uncertain" });
    const [pid] = await rr.statusPids();
    expect(alive(pid)).toBe(false);
  });

  it("F5: dispose stops a running status check", async () => {
    PAIR_TIMING.statusTimeoutMs = 60_000;
    const rr = await fake({
      runs: [[{ exit: 0 }]],
      status: { stdout: JSON.stringify({ state: "none" }), waitFile: gate("never") },
      ignoreTerm: true,
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    await watch(sessionId).until(state_("uncertain"));
    void sessions.check(sessionId);
    await vi.waitFor(async () => expect(await rr.statusPids()).toHaveLength(1));
    const [pid] = await rr.statusPids();
    sessions.dispose();
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2000 });
  });

  it("F7: an out-of-range retry delay neither throws nor breaks other listeners", async () => {
    await fake({
      runs: [[{ out: JSON.stringify({ event: PAIR_EVENT_NAMES.refused, created: false, retry_after: 1e20 }) }, { hold: true }]],
    });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    // A listener that throws on every view does not stop the others.
    sessions.watch(sessionId, DEMO_ORIGIN, () => {
      throw new Error("listener failed");
    }, new AbortController().signal);
    const view = await watch(sessionId).until(state_("refused"));
    expect(Number.isNaN(Date.parse(view.retryAt ?? ""))).toBe(false);
    expect(describePair(view).againDisabled).toBe(true);
  });

  it("F8: a refused card knows when Get a new link becomes pressable", () => {
    const now = Date.parse("2026-12-07T10:00:00Z");
    const view: PairView = { sessionId: "ps_x", origin: DEMO_ORIGIN, state: "refused", retryAt: "2026-12-07T10:00:10Z" };
    expect(retryDelay(view, now)).toBe(10_000);
    expect(describePair(view, now).againDisabled).toBe(true);
    expect(retryDelay(view, now + 10_000)).toBeNull();
    expect(describePair(view, now + 10_000).againDisabled).toBe(false);
    expect(retryDelay({ ...view, state: "waiting" }, now)).toBeNull();
  });

  it("F8 and F6: the pair block redraws at retryAt, and Home's block restarts on a new session", async () => {
    const card = await readFile(join(__dirname, "..", "client", "pair-card.tsx"), "utf8");
    expect(card).toMatch(/retryDelay\(shown, now\)/);
    expect(card).toMatch(/clearTimeout\(timer\)/);
    const home = await readFile(join(__dirname, "..", "client", "home-view.tsx"), "utf8");
    expect(home).toMatch(/<PairBlock\s+key=\{pair\.current\.sessionId\}/);
  });

  it("F6: a block given another session starts over from it; following a new link keeps working", () => {
    const start = { given: "ps_a", id: "ps_a" };
    const followed = { given: "ps_a", id: "ps_a2" }; // after Get a new link
    expect(blockSession(followed, "ps_a")).toBe(followed);
    expect(blockSession(followed, "ps_b")).toEqual({ given: "ps_b", id: "ps_b" });
    expect(blockSession(start, "ps_a")).toBe(start);
  });
});

describe("review fix round 2", () => {
  const refusedAfter = (seconds: number) =>
    JSON.stringify({ event: PAIR_EVENT_NAMES.refused, created: false, retry_after: seconds });

  it("F9: a 172800 s wait keeps its 2-day deadline", async () => {
    await fake({ runs: [[{ out: refusedAfter(172_800) }, { hold: true }]] });
    const before = Date.now();
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("refused"));
    const at = Date.parse(view.retryAt ?? "");
    expect(at - before).toBeGreaterThanOrEqual(172_800_000);
    expect(at - Date.now()).toBeLessThanOrEqual(172_800_000);
    expect(describePair(view).againDisabled).toBe(true);
  });

  it("F9: a 1e20 s wait still never throws, and keeps the button disabled", async () => {
    await fake({ runs: [[{ out: refusedAfter(1e20) }, { hold: true }]] });
    const { sessionId } = await sessions.start(DEMO_ORIGIN);
    const view = await watch(sessionId).until(state_("refused"));
    expect(Number.isNaN(Date.parse(view.retryAt ?? ""))).toBe(false);
    expect(describePair(view).againDisabled).toBe(true);
  });

  it("F9: a long wait is armed in steps setTimeout can hold", () => {
    expect(timerStep(10_000)).toBe(10_050);
    expect(timerStep(2 * 86_400_000)).toBe(2 * 86_400_000 + 50);
    expect(timerStep(30 * 86_400_000)).toBe(MAX_TIMER_MS);
  });

  it("F8: with one clock reading, a disabled button always has a redraw armed", () => {
    const retryAt = Date.parse("2026-12-07T10:00:10Z");
    const view: PairView = { sessionId: "ps_x", origin: DEMO_ORIGIN, state: "refused", retryAt: new Date(retryAt).toISOString() };
    for (const now of [retryAt - 2, retryAt - 1, retryAt, retryAt + 1]) {
      const disabled = describePair(view, now).againDisabled;
      expect(disabled, `at ${now - retryAt} ms`).toBe(retryDelay(view, now) !== null);
    }
  });

  it("F8: the card reads the clock once for both helpers", async () => {
    const card = await readFile(join(__dirname, "..", "client", "pair-card.tsx"), "utf8");
    expect(card).toMatch(/const now = Date\.now\(\);/);
    expect(card).toMatch(/describePair\(shown, now\)/);
    expect(card).toMatch(/retryDelay\(shown, now\)/);
    expect(card).toMatch(/setTick\(\(t\) => t \+ 1\), timerStep\(wait\)\)/);
  });
});
