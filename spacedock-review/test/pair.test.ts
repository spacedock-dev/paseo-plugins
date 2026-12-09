// Pairing from the plugin over the service's API, against a local mock Review server (test/mock-review.ts).
// XDG_STATE_HOME is a temp folder; nothing reaches a real service. Demo values only.
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockSession,
  describePair,
  MAX_TIMER_MS,
  offersNewLink,
  openPairLink,
  retryDelay,
  timerStep,
} from "../client/pair-view";
import { credentialPath, escapeOrigin, loadCredential } from "../server/credential";
import { processStart } from "../server/lock";
import { linkFits, PAIR_TIMING, PAIR_TUPLE, PairError, PairSessions } from "../server/pair";
import { flushPairCards, PAIR_TOOL_TEXT, pairTool } from "../server/pair-tool";
import { pairCardSchema, type PairOverview, type PairView } from "../shared/pair";
import { PLUGIN_VERSION } from "../shared/version";
import { tempState } from "./helpers";
import { MOCK_ORIGIN as ORIGIN, MockReview } from "./mock-review";

const CODE = "BCDF-GHJK";
const VALID = { deviceId: `dev_${"a".repeat(26)}`, secret: `sec_${"b".repeat(51)}a` };

let state: Awaited<ReturnType<typeof tempState>>;
let sessions: PairSessions;
let mock: MockReview;
let output: string[];
const timing = { ...PAIR_TIMING };

beforeEach(async () => {
  state = await tempState();
  sessions = new PairSessions();
  mock = new MockReview();
  await mock.start();
  // 5 s intervals become 5 ms; the 610 s create window becomes 0.61 s.
  PAIR_TIMING.scale = 0.001;
  output = [];
  const record = (...args: unknown[]) => output.push(args.map(String).join(" "));
  for (const level of ["log", "warn", "error", "info", "debug", "trace"] as const) {
    vi.spyOn(console, level).mockImplementation(record);
  }
});
afterEach(async () => {
  sessions.dispose();
  Object.assign(PAIR_TIMING, timing);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await mock.stop();
  await state.cleanup();
});

/** Watches a session; `until` resolves with the first view that matches. */
function watch(sessionId: string, origin = ORIGIN, on: PairSessions = sessions) {
  const views: PairView[] = [];
  const waiters: Array<{ test: (v: PairView) => boolean; resolve: (v: PairView) => void }> = [];
  const abort = new AbortController();
  on.watch(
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

const is = (s: PairView["state"]) => (v: PairView) => v.state === s;
const pairingDir = () => join(state.dir, "paseo-spacedock-review", "pairing");
const recordFile = () => join(pairingDir(), `pair-${escapeOrigin(ORIGIN)}`);
const lockDir = () => `${recordFile()}.lock`;
/** Waits until no run holds the origin's pairing lock (a run releases it just after its last update). */
const lockGone = () => vi.waitFor(() => expect(readdir(pairingDir()).catch(() => [])).resolves.not.toContain(`pair-${escapeOrigin(ORIGIN)}.lock`));

async function placeCredential(body = JSON.stringify(VALID), mode = 0o600) {
  const dir = join(state.dir, "subspace", "relay");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  await writeFile(credentialPath(ORIGIN), body, { mode });
  await chmod(credentialPath(ORIGIN), mode);
}

async function startWaiting() {
  const { sessionId } = await sessions.start(ORIGIN);
  const w = watch(sessionId);
  const view = await w.until(is("waiting"));
  return { sessionId, w, view };
}

describe("start: the agent sees no code and no link, and nothing is sent until a card watches", () => {
  it("the tool returns a fixed sentence, and the row holds only { sessionId, origin }", async () => {
    const tool = pairTool(sessions);
    const result = await tool.execute({ origin: ORIGIN }, { agent: { id: "agent-1" } } as never);
    expect(result.text).toBe(PAIR_TOOL_TEXT);
    const rows: unknown[] = [];
    await flushPairCards("agent-1", async (row) => void rows.push(row));
    expect(rows).toHaveLength(1);
    const data = (rows[0] as { data: unknown }).data;
    expect(Object.keys(data as object).sort()).toEqual(["origin", "sessionId"]);
    expect(pairCardSchema.parse(data).origin).toBe(ORIGIN);
    expect(mock.requests).toEqual([]);
  });

  it("start answers ids only; the first request goes out once a client watches", async () => {
    const { sessionId } = await sessions.start(ORIGIN);
    expect(mock.requests).toEqual([]);
    watch(sessionId);
    await vi.waitFor(() => expect(mock.requests.length).toBeGreaterThan(0));
  });

  it("refuses an origin that is not https", async () => {
    await expect(sessions.start("http://review.example")).rejects.toBeInstanceOf(PairError);
  });

  it("two starts share one session and one pairing request", async () => {
    const a = await sessions.start(ORIGIN);
    const b = await sessions.start(ORIGIN);
    expect(b).toEqual({ ...a, reused: true });
    await watch(a.sessionId).until(is("waiting"));
    watch(b.sessionId);
    expect(mock.calls("POST /api/pair/intent")).toHaveLength(1);
  });
});

describe("the whole path: credential, binding check, metadata, request, approval, token, bind", () => {
  it("creates rr's credential file, shows the code, and pairs once Pair is pressed", async () => {
    const { sessionId, w, view } = await startWaiting();
    // The credential is at rr's path, private, in rr's format.
    const credential = await loadCredential(ORIGIN);
    expect(credential?.deviceId).toMatch(/^dev_/);
    expect((await lstat(credentialPath(ORIGIN))).mode & 0o777).toBe(0o600);
    // The card shows the code; the link opens only in the browser.
    expect(view.code).toBe(CODE);
    expect(linkFits(view.link!, ORIGIN)).toBe(true);
    const display = describePair(view);
    expect(display.code).toBe(CODE);
    expect(display.actions).toEqual(["open", "cancel"]);
    expect(JSON.stringify(display)).not.toContain(view.link!);

    // The request: honest tuple, a 32-byte base64url key, the credential in headers only.
    const [create] = mock.calls("POST /api/pair/intent");
    const sent = Object.fromEntries(new URLSearchParams(create.body.toString("utf8")));
    expect(sent).toEqual({ ...PAIR_TUPLE, version: PLUGIN_VERSION });
    expect(sent).not.toHaveProperty("for");
    expect(String(create.headers["idempotency-key"])).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(create.headers["x-subspace-device"]).toBe(credential!.deviceId);
    for (const r of mock.requests) expect(r.path).not.toContain(credential!.secret);

    mock.approve();
    const paired = await w.until(is("paired"));
    expect(paired.account).toBe("demo@example.com");
    expect(paired).not.toHaveProperty("code");
    expect(paired).not.toHaveProperty("link");
    expect(mock.bound.get(credential!.deviceId)).toBe("demo@example.com");
    // Spent material is deleted.
    await expect(readFile(recordFile())).rejects.toThrow();
    // Home learns the account.
    const overviews: PairOverview[] = [];
    sessions.watchOverview((o) => overviews.push(o), new AbortController().signal);
    expect(overviews[0].accounts).toEqual([{ origin: ORIGIN, email: "demo@example.com" }]);
    expect(sessionId).toMatch(/^ps_/);
    // Order of calls follows /pair.md.
    expect(mock.requests.map((r) => `${r.method} ${r.path}`).filter((r, i, all) => all.indexOf(r) === i)).toEqual([
      "GET /api/device/binding",
      "GET /.well-known/oauth-authorization-server",
      "POST /api/pair/intent",
      "POST /api/pair/intent/status",
      "POST /api/pair/device_authorization",
      "POST /api/pair/token",
      "POST /api/device/binding",
    ]);
  });

  it("reuses rr's existing credential, never rewriting it", async () => {
    await placeCredential();
    const before = await lstat(credentialPath(ORIGIN));
    await startWaiting();
    expect(mock.calls("POST /api/pair/intent")[0].headers["x-subspace-device"]).toBe(VALID.deviceId);
    expect((await lstat(credentialPath(ORIGIN))).mtimeMs).toBe(before.mtimeMs);
  });

  it("a computer already bound gets no code and no request", async () => {
    await placeCredential();
    mock.bound.set(VALID.deviceId, "demo@example.com");
    const { sessionId } = await sessions.start(ORIGIN);
    await watch(sessionId).until(is("already_paired"));
    expect(mock.calls("POST /api/pair/intent")).toEqual([]);
  });

  it("an unsafe credential file is refused and left as it is; nothing is sent", async () => {
    await placeCredential(JSON.stringify(VALID), 0o644);
    const { sessionId } = await sessions.start(ORIGIN);
    const view = await watch(sessionId).until(is("unavailable"));
    expect(view.notice).toMatch(/mode 600/);
    expect(mock.requests).toEqual([]);
    expect(await readFile(credentialPath(ORIGIN), "utf8")).toBe(JSON.stringify(VALID));
  });

  it("a service without the unnamed pairing capability creates nothing", async () => {
    mock.capabilities = ["browser-armed-agent-pairing-v1"];
    const { sessionId } = await sessions.start(ORIGIN);
    const view = await watch(sessionId).until(is("ended"));
    expect(view.notice).toBe("This Spacedock Review does not offer pairing from Paseo.");
    expect(mock.calls("POST /api/pair/intent")).toEqual([]);
  });

  it("a status reply with a repeated field is not trusted: uncertain, never paired", async () => {
    mock.on("POST /api/pair/intent/status", () => ({
      status: 200,
      raw: '{"status":"awaiting_approval","status":"approved","terminal":false,"deadline_phase":"approval","expires_in":500,"interval":5}',
    }));
    const { w } = await startWaiting();
    await w.until(is("uncertain"));
    expect(mock.calls("POST /api/pair/device_authorization")).toEqual([]);
  });
});

describe("ended and cancelled requests", () => {
  it("expired offers Get a new link, which starts a new request", async () => {
    const { sessionId, w } = await startWaiting();
    mock.endIntent("expired", "approval_deadline");
    const view = await w.until(is("expired"));
    expect(offersNewLink(view)).toBe(true);
    const { sessionId: next } = await sessions.again(sessionId);
    expect(next).not.toBe(sessionId);
    await watch(next).until(is("waiting"));
    expect(mock.calls("POST /api/pair/intent")).toHaveLength(2);
  });

  it("Get a new link is refused while a request is live", async () => {
    const { sessionId } = await startWaiting();
    await expect(sessions.again(sessionId)).rejects.toThrow("only once the last one has ended");
  });

  it("Cancel asks the service to cancel; its confirmed status makes it cancelled", async () => {
    const { sessionId, w } = await startWaiting();
    expect((await sessions.cancel(sessionId)).state).toBe("cancelled");
    await w.until(is("cancelled"));
    const [cancel] = mock.calls("POST /api/pair/cancel");
    expect(new URLSearchParams(cancel.body.toString()).get("reason")).toBe("stopped");
    await expect(readFile(recordFile())).rejects.toThrow();
  });

  it("Cancel the service does not confirm is uncertain, not cancelled", async () => {
    const { sessionId } = await startWaiting();
    mock.on("POST /api/pair/cancel", () => ({ status: 503, body: { error: "temporarily_unavailable" } }));
    mock.on("POST /api/pair/intent/status", () => ({ status: 503, body: { error: "temporarily_unavailable" } }));
    expect((await sessions.cancel(sessionId)).state).toBe("uncertain");
  });

  it("a request already open elsewhere for this computer is not replaced", async () => {
    mock.on("POST /api/pair/intent", () => ({ status: 409, body: { error: "request_pending" } }));
    const { sessionId } = await sessions.start(ORIGIN);
    const view = await watch(sessionId).until(is("ended"));
    expect(view.notice).toMatch(/still open/);
    expect(mock.calls("POST /api/pair/intent")).toHaveLength(1);
  });
});

describe("uncertain outcomes: the same saved request and key, never a new one", () => {
  it("an unanswered create is retried with the same key and the same bytes", async () => {
    mock.on("POST /api/pair/intent", (_req, n) => (n < 3 ? { status: 503, body: { error: "temporarily_unavailable" } } : undefined));
    await startWaiting();
    const creates = mock.calls("POST /api/pair/intent");
    expect(creates).toHaveLength(3);
    expect(new Set(creates.map((c) => String(c.headers["idempotency-key"]))).size).toBe(1);
    expect(new Set(creates.map((c) => c.body.toString())).size).toBe(1);
  });

  it("a create never answered within the window is uncertain; Check again resends the same request", async () => {
    let down = true;
    mock.on("POST /api/pair/intent", () => (down ? { status: 503, body: { error: "temporarily_unavailable" } } : undefined));
    const { sessionId } = await sessions.start(ORIGIN);
    const w = watch(sessionId);
    await w.until(is("uncertain"), 8000);
    const record = JSON.parse(await readFile(recordFile(), "utf8")) as { key: string };
    expect((await lstat(recordFile())).mode & 0o777).toBe(0o600);
    down = false;
    await sessions.check(sessionId);
    await w.until(is("waiting"));
    const keys = new Set(mock.calls("POST /api/pair/intent").map((c) => String(c.headers["idempotency-key"])));
    expect(keys).toEqual(new Set([record.key]));
  });

  it("a refusal with a long wait keeps its deadline and never throws", async () => {
    for (const seconds of [172_800, 1e20]) {
      mock.on("POST /api/pair/intent", () => ({ status: 429, body: { error: "slow_down" }, headers: { "retry-after": String(seconds) } }));
      const fresh = new PairSessions();
      const before = Date.now();
      const { sessionId } = await fresh.start(ORIGIN);
      const view = await watch(sessionId, ORIGIN, fresh).until(is("refused"), 8000);
      const at = Date.parse(view.retryAt ?? "");
      expect(Number.isNaN(at)).toBe(false);
      if (seconds === 172_800) expect(at - before).toBeGreaterThanOrEqual(172_800_000);
      expect(describePair(view).againDisabled).toBe(true);
      fresh.dispose();
      await lockGone();
    }
  });

  it("after a daemon restart, a card's session is uncertain; Check again returns to the same code", async () => {
    const { view } = await startWaiting();
    sessions.dispose();
    await lockGone();
    const restarted = new PairSessions();
    const w = watch(view.sessionId, ORIGIN, restarted);
    expect(w.last().state).toBe("uncertain");
    await restarted.check(view.sessionId);
    const again = await w.until(is("waiting"));
    expect(again.code).toBe(CODE);
    expect(again.link).toBe(view.link);
    expect(mock.calls("POST /api/pair/intent")).toHaveLength(1);
    mock.approve();
    await w.until(is("paired"));
    restarted.dispose();
  });

  it("a lost token answer is not replayed: the request is cancelled and its outcome read", async () => {
    mock.on("POST /api/pair/token", () => ({ status: 503, body: { error: "temporarily_unavailable" } }));
    const { w } = await startWaiting();
    mock.approve();
    await w.until(is("cancelled"));
    expect(mock.calls("POST /api/pair/token")).toHaveLength(1);
    expect(mock.calls("POST /api/pair/cancel")).toHaveLength(1);
    expect(mock.calls("POST /api/device/binding")).toEqual([]);
  });
});

describe("fix round 1: private folders, the cross-process lock, the deadline and Retry-After", () => {
  it("a pairing folder that is a symlink (here to rr's credential folder) is refused; nothing there is written or deleted", async () => {
    await placeCredential();
    const before = await readFile(credentialPath(ORIGIN), "utf8");
    await mkdir(join(state.dir, "paseo-spacedock-review"), { recursive: true, mode: 0o700 });
    await symlink(join(state.dir, "subspace", "relay"), pairingDir());
    const { sessionId } = await sessions.start(ORIGIN);
    const view = await watch(sessionId).until(is("unavailable"));
    expect(view.notice).toMatch(/state folder is not private/);
    expect(mock.calls("POST /api/pair/intent")).toEqual([]);
    expect(await readFile(credentialPath(ORIGIN), "utf8")).toBe(before);
    expect((await readdir(join(state.dir, "subspace", "relay"))).sort()).toEqual([escapeOrigin(ORIGIN)]);
  });

  it("clean-up deletes only a verified pairing record, never another file under its name", async () => {
    await placeCredential();
    mock.bound.set(VALID.deviceId, "demo@example.com");
    await mkdir(pairingDir(), { recursive: true, mode: 0o700 });
    await chmod(join(state.dir, "paseo-spacedock-review"), 0o700);
    await writeFile(recordFile(), JSON.stringify(VALID), { mode: 0o600 });
    const { sessionId } = await sessions.start(ORIGIN);
    await watch(sessionId).until(is("already_paired"));
    await lockGone();
    expect(await readFile(recordFile(), "utf8")).toBe(JSON.stringify(VALID));
  });

  it("a lock held by a live process stops a second pairing before any request", async () => {
    await mkdir(lockDir(), { recursive: true, mode: 0o700 });
    await chmod(pairingDir(), 0o700);
    await chmod(join(state.dir, "paseo-spacedock-review"), 0o700);
    await writeFile(join(lockDir(), "owner"), JSON.stringify({ token: "other", pid: process.pid, start: await processStart(process.pid) }));
    const { sessionId } = await sessions.start(ORIGIN);
    const view = await watch(sessionId).until(is("uncertain"));
    expect(view.notice).toMatch(/Another Paseo on this computer/);
    expect(mock.calls("POST /api/pair/intent")).toEqual([]);
    // Check again does not take it either.
    await sessions.check(sessionId);
    expect(mock.calls("POST /api/pair/intent")).toEqual([]);
  });

  it("a lock left by a process that is gone is taken over", async () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    await mkdir(lockDir(), { recursive: true, mode: 0o700 });
    await chmod(pairingDir(), 0o700);
    await chmod(join(state.dir, "paseo-spacedock-review"), 0o700);
    await writeFile(join(lockDir(), "owner"), JSON.stringify({ token: "other", pid: dead, start: null }));
    await startWaiting();
  });

  it("stops polling at the deadline and keeps the record for Check again", async () => {
    mock.intentExpiresIn = 30; // 30 ms at the test scale
    const { sessionId, w } = await startWaiting();
    const view = await w.until(is("uncertain"));
    expect(view.notice).toMatch(/time is up/);
    const polls = mock.calls("POST /api/pair/intent/status").length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.calls("POST /api/pair/intent/status")).toHaveLength(polls);
    expect(JSON.parse(await readFile(recordFile(), "utf8"))).toHaveProperty("intent");
    // The service still says waiting: Check again resumes the same request, nothing was deleted.
    await lockGone();
    mock.intentExpiresIn = 540;
    await sessions.check(sessionId);
    expect((await w.until(is("waiting"))).code).toBe(CODE);
  });

  it("waits out a Retry-After in full, past the 60 s back-off cap", async () => {
    mock.on("POST /api/pair/intent", (_req, n) =>
      n === 1 ? { status: 503, body: { error: "temporarily_unavailable" }, headers: { "retry-after": "200" } } : undefined,
    );
    await startWaiting();
    const [first, second] = mock.calls("POST /api/pair/intent");
    // 200 s at the test scale is 200 ms; the old cap would have retried after 60 ms.
    expect(second.at - first.at).toBeGreaterThanOrEqual(195);
    expect(second.headers["idempotency-key"]).toBe(first.headers["idempotency-key"]);
  });

  it("a refusal to wait past the window keeps the saved request; the next try resends the same key", async () => {
    mock.on("POST /api/pair/intent", (_req, n) =>
      n === 1 ? { status: 429, body: { error: "slow_down" }, headers: { "retry-after": "1" } } : undefined,
    );
    PAIR_TIMING.createWindowMs = 0;
    const { sessionId } = await sessions.start(ORIGIN);
    const refused = await watch(sessionId).until(is("refused"));
    const saved = JSON.parse(await readFile(recordFile(), "utf8")) as { key: string };
    await vi.waitFor(() => expect(retryDelay(refused)).toBeNull(), { timeout: 3000 });
    await lockGone();
    const { sessionId: next } = await sessions.again(sessionId);
    await watch(next).until(is("waiting"));
    const keys = mock.calls("POST /api/pair/intent").map((c) => String(c.headers["idempotency-key"]));
    expect(new Set(keys)).toEqual(new Set([saved.key]));
  });
});

describe("fix round 2: a Retry-After holds across calls and restarts", () => {
  it("saves the wait with the request; a restarted plugin sends nothing before it", async () => {
    mock.on("POST /api/pair/intent", (_req, n) =>
      n === 1 ? { status: 429, body: { error: "slow_down" }, headers: { "retry-after": "300" } } : undefined,
    );
    PAIR_TIMING.createWindowMs = 0;
    const { sessionId } = await sessions.start(ORIGIN);
    await watch(sessionId).until(is("refused"));
    const saved = JSON.parse(await readFile(recordFile(), "utf8")) as { retryNotBefore: number };
    expect(saved.retryNotBefore).toBeGreaterThan(Date.now());
    await lockGone();
    // A new plugin process (same state folder) right away: refused again, with no request sent.
    const restarted = new PairSessions();
    try {
      const { sessionId: again } = await restarted.start(ORIGIN);
      await watch(again, ORIGIN, restarted).until(is("refused"));
      expect(mock.calls("POST /api/pair/intent")).toHaveLength(1);
      await lockGone();
      // Once the saved time has passed, the same request is sent again.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, saved.retryNotBefore - Date.now()) + 20));
      const { sessionId: later } = await restarted.start(ORIGIN);
      await watch(later, ORIGIN, restarted).until(is("waiting"));
      expect(mock.calls("POST /api/pair/intent")).toHaveLength(2);
    } finally {
      restarted.dispose();
    }
  });
});

describe("hygiene: nothing private is logged or leaves the daemon", () => {
  it("prints nothing, and the private files are mode 600", async () => {
    const { w } = await startWaiting();
    const intentFiles = await readdir(pairingDir());
    // The record and, while the run holds it, the origin's lock; never a name a credential could have.
    expect(intentFiles.sort()).toEqual([`pair-${escapeOrigin(ORIGIN)}`, `pair-${escapeOrigin(ORIGIN)}.lock`]);
    expect((await lstat(recordFile())).mode & 0o777).toBe(0o600);
    mock.approve();
    await w.until(is("paired"));
    expect(output).toEqual([]);
  });
});

describe("the card (client helpers)", () => {
  it("opens nothing when the link is on another origin or not https", () => {
    const opener = vi.fn(async (_url: string) => {});
    const base = { sessionId: "ps_x", origin: ORIGIN, state: "waiting" as const, code: CODE };
    expect(openPairLink({ ...base, link: "https://evil.example/pair/intent/x" }, opener)).toBe(false);
    expect(openPairLink({ ...base, link: "http://review.example/pair/intent/x" }, opener)).toBe(false);
    expect(opener).not.toHaveBeenCalled();
    expect(openPairLink({ ...base, link: `${ORIGIN}/pair/intent/x` }, opener)).toBe(true);
  });

  it("a refused card knows when Get a new link becomes pressable", () => {
    const now = Date.parse("2026-12-07T10:00:00Z");
    const view: PairView = { sessionId: "ps_x", origin: ORIGIN, state: "refused", retryAt: "2026-12-07T10:00:10Z" };
    expect(retryDelay(view, now)).toBe(10_000);
    expect(describePair(view, now).againDisabled).toBe(true);
    expect(retryDelay(view, now + 10_000)).toBeNull();
    expect(describePair(view, now + 10_000).againDisabled).toBe(false);
    for (const t of [now + 9_998, now + 9_999, now + 10_000, now + 10_001]) {
      expect(describePair(view, t).againDisabled).toBe(retryDelay(view, t) !== null);
    }
  });

  it("a long wait is armed in steps setTimeout can hold", () => {
    expect(timerStep(10_000)).toBe(10_050);
    expect(timerStep(30 * 86_400_000)).toBe(MAX_TIMER_MS);
  });

  it("a block given another session starts over from it", () => {
    const followed = { given: "ps_a", id: "ps_a2" };
    expect(blockSession(followed, "ps_a")).toBe(followed);
    expect(blockSession(followed, "ps_b")).toEqual({ given: "ps_b", id: "ps_b" });
  });

  it("the card and Home redraw at retryAt and read the clock once", async () => {
    const card = await readFile(join(__dirname, "..", "client", "pair-card.tsx"), "utf8");
    expect(card).toMatch(/const now = Date\.now\(\);/);
    expect(card).toMatch(/retryDelay\(shown, now\)/);
    const home = await readFile(join(__dirname, "..", "client", "home-view.tsx"), "utf8");
    expect(home).toMatch(/<PairBlock\s+key=\{pair\.current\.sessionId\}/);
  });
});
