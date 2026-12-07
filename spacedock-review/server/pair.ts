// Pairing sessions: runs `rr pair` on this computer and hands its code and link to the person's Paseo
// app over `pair.watch`, and to nothing else. The code and link live in this process's memory only, and
// only while a session waits for the person to press Pair. Nothing from rr is logged: not its stdout,
// not its stderr, not its exit text.
//
// Failure rules: a request that is still usable sends the person back to the same link; a request
// confirmed ended offers a new link; anything uncertain is checked first, read-only, and never resubmitted.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import {
  DONE_STATES,
  ENDED_STATES,
  type PairOverview,
  type PairState,
  type PairView,
} from "../shared/pair";
import { normalOrigin } from "../shared/review";
import { findRr } from "./publish";
import { pairedOrigins } from "./relay";
import { type PairEvent, pairArgs, parsePairLine, parsePairStatus, startsPairing, statusArgs } from "./rr-pair-events";

export class PairError extends Error {}

/**
 * How long the status check may run, and how long rr gets to exit after SIGTERM before SIGKILL. Tests
 * may shorten them.
 */
export const PAIR_TIMING = { statusTimeoutMs: 30_000, killGraceMs: 2_000 };

/** The latest time a Date can hold; a refusal's wait past it (or not a number) is clamped to it. */
const MAX_DATE_MS = 8.64e15;

/** SIGTERM now, SIGKILL after the grace period if the child is still running. */
function killWithGrace(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, PAIR_TIMING.killGraceMs);
  child.once("close", () => clearTimeout(timer));
}

/** Calls `push` and swallows what it throws: one failing listener never stops rr's line handling. */
function safely<T>(push: (value: T) => void, value: T): void {
  try {
    push(value);
  } catch {
    // A listener's own failure is its own.
  }
}

const NOTICE = {
  unexpectedAddress: "rr gave an unexpected address; nothing was opened.",
  noFinal: "Not sure whether this computer was paired.",
  untracked: "This pairing request is no longer tracked here.",
  checkFailed: "Could not check. Nothing new was started.",
  nothingPaired: "Nothing was paired.",
  noRr: "Update rr (subspace-relay-client) on this computer to pair from Paseo.",
} as const;

interface Session {
  id: string;
  origin: string;
  state: PairState;
  code?: string;
  link?: string;
  expiresAt?: string;
  account?: string;
  notice?: string;
  retryAt?: string;
  next?: string;
  /** rr was started for this session (it is started once, when the first client watches). */
  spawned: boolean;
  child?: ChildProcess;
  /** Resolves once the rr child has exited (at once when there is none). */
  exited: Promise<void>;
  /** Set on the first final event (or once rr is stopped): later lines from rr are ignored. */
  ignoring: boolean;
  /** Bumped by each status check; a check's answer applies only while its own revision is current. */
  checkRev: number;
  createdAt: number;
}

type Listener = (view: PairView) => void;

const LIVE: ReadonlySet<PairState> = new Set(["starting", "waiting", "pending", "checking", "uncertain"]);

/** Every pairing session of this daemon, at most one live per origin. */
export class PairSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly overviewListeners = new Set<(overview: PairOverview) => void>();
  private readonly accounts = new Map<string, string>();
  private latest: string | null = null;
  /** Set by dispose(): no run spawns rr after it, even one whose lookup was pending. */
  private disposed = false;
  /** Running status checks, so dispose() can stop them. */
  private readonly statusChildren = new Set<ChildProcess>();

  /** The view a client may see. Code and link only while waiting. */
  view(id: string): PairView | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const waiting = s.state === "waiting";
    return {
      sessionId: s.id,
      origin: s.origin,
      state: s.state,
      ...(waiting && s.code ? { code: s.code } : {}),
      ...(waiting && s.link ? { link: s.link } : {}),
      ...(s.expiresAt && (waiting || s.state === "pending") ? { expiresAt: s.expiresAt } : {}),
      ...(s.account ? { account: s.account } : {}),
      ...(s.notice ? { notice: s.notice } : {}),
      ...(s.retryAt ? { retryAt: s.retryAt } : {}),
      ...(s.next ? { nextSessionId: s.next } : {}),
    };
  }

  overview(): PairOverview {
    const current = this.latest ? this.sessions.get(this.latest) : undefined;
    return {
      accounts: [...this.accounts].map(([origin, email]) => ({ origin, email })),
      current: current ? { sessionId: current.id, origin: current.origin } : null,
    };
  }

  private liveFor(origin: string): Session | undefined {
    // A session that forwards to a successor is not live itself: cards follow it to the successor.
    return [...this.sessions.values()].find((s) => s.origin === origin && LIVE.has(s.state) && !s.next);
  }

  /**
   * Starts a pairing for `origin`, or hands back the live one: a second start while a session is live
   * never starts a second `rr pair`. rr itself runs only once a client watches the session.
   */
  async start(originInput: string): Promise<{ sessionId: string; origin: string; reused: boolean }> {
    const origin = normalOrigin(originInput.trim());
    if (!origin) throw new PairError("Give the Spacedock Review address as https://<host>.");
    const live = this.liveFor(origin);
    if (live) return { sessionId: live.id, origin, reused: true };
    const session = this.create(origin);
    if ((await pairedOrigins()).includes(origin)) {
      // Already paired: no code is created.
      this.update(session, { state: "already_paired", account: this.accounts.get(origin) });
    }
    // Another start may have created a live session while the paired check ran: keep only one.
    const other = this.liveFor(origin);
    if (other && other.id !== session.id && session.state === "starting") {
      this.sessions.delete(session.id);
      return { sessionId: other.id, origin, reused: true };
    }
    return { sessionId: session.id, origin, reused: false };
  }

  private create(origin: string, id: string = `ps_${randomBytes(12).toString("base64url")}`): Session {
    const session: Session = { id, origin, state: "starting", spawned: false, exited: Promise.resolve(), ignoring: false, checkRev: 0, createdAt: Date.now() };
    this.sessions.set(id, session);
    this.latest = id;
    this.emitOverview();
    return session;
  }

  /**
   * Sends the session's view now and on every change, until `signal` aborts. The first watch of a
   * starting session runs rr. A session this daemon does not know (it restarted) is uncertain: it is
   * checked, never restarted.
   */
  watch(sessionId: string, originInput: string, push: (view: PairView) => void, signal: AbortSignal): void {
    if (signal.aborted) return;
    let session = this.sessions.get(sessionId);
    if (!session) {
      const origin = normalOrigin(originInput);
      if (!origin) throw new PairError("Give the Spacedock Review address as https://<host>.");
      session = {
        id: sessionId,
        origin,
        state: "uncertain",
        notice: NOTICE.untracked,
        spawned: true,
        exited: Promise.resolve(),
        ignoring: true,
        checkRev: 0,
        createdAt: Date.now(),
      };
      const live = this.liveFor(origin);
      if (live) session.next = live.id;
      this.sessions.set(sessionId, session);
    }
    const set = this.listeners.get(sessionId) ?? new Set<Listener>();
    this.listeners.set(sessionId, set);
    set.add(push);
    signal.addEventListener("abort", () => set.delete(push), { once: true });
    const view = this.view(sessionId);
    if (view) safely(push, view);
    if (session.state === "starting" && !session.spawned) void this.run(session);
  }

  watchOverview(push: (overview: PairOverview) => void, signal: AbortSignal): void {
    if (signal.aborted) return;
    this.overviewListeners.add(push);
    signal.addEventListener("abort", () => this.overviewListeners.delete(push), { once: true });
    push(this.overview());
  }

  private emitOverview(): void {
    const overview = this.overview();
    for (const push of this.overviewListeners) safely(push, overview);
  }

  private update(session: Session, patch: Partial<Session>): void {
    Object.assign(session, patch);
    // Once nothing is live, the code and link are no use to anyone: drop them from memory. While a live
    // session is uncertain they stay here, unseen, so a check that finds the request usable can send the
    // person back to the same link.
    if (!LIVE.has(session.state)) {
      delete session.code;
      delete session.link;
    }
    // The first final event wins: rr is stopped and anything it prints later is ignored. An uncertain
    // session stops rr too; only the read-only check settles it.
    if (!LIVE.has(session.state) || session.state === "uncertain") this.stop(session);
    if (DONE_STATES.has(session.state) && session.account) this.accounts.set(session.origin, session.account);
    const view = this.view(session.id);
    if (view) for (const push of this.listeners.get(session.id) ?? []) safely(push, view);
    this.emitOverview();
  }

  private async run(session: Session): Promise<void> {
    session.spawned = true;
    // Never two rr pair runs for one origin at once. This is the only place a run starts, so every entry
    // point (the tool, the card, Home, "Get a new link") waits here until each earlier run for this origin
    // has exited, after stop()'s SIGTERM-then-SIGKILL. Starts in the meantime share this session.
    const rr = await findRr();
    for (;;) {
      const earlier = [...this.sessions.values()].filter((s) => s !== session && s.origin === session.origin);
      for (const s of earlier) if (s.ignoring || !LIVE.has(s.state)) this.stop(s);
      const running = earlier.filter((s) => s.child && s.child.exitCode === null && s.child.signalCode === null);
      if (running.length === 0) break;
      await Promise.all(running.map((s) => s.exited));
    }
    // From this check to the spawn there is no await: a session cancelled or replaced during any wait
    // above never runs rr.
    if (this.disposed || session.state !== "starting" || this.liveFor(session.origin) !== session) return;
    const args = pairArgs(session.origin);
    let child: ChildProcess;
    try {
      child = spawn(rr, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    } catch {
      this.update(session, { state: "unavailable", notice: NOTICE.noRr });
      return;
    }
    session.child = child;
    session.exited = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    // rr's stderr is read and dropped: it may hold the code or the link.
    child.stderr?.resume();
    let finished = false;
    const finish = () => {
      finished = true;
      session.child = undefined;
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (finished) return;
      finish();
      if (error.code === "ENOENT") this.update(session, { state: "unavailable", notice: NOTICE.noRr });
      else this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
    });
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      if (finished || session.ignoring) return;
      const event = parsePairLine(line);
      if (!event) return;
      try {
        this.apply(session, event);
      } catch {
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      }
    });
    child.on("close", () => {
      lines.close();
      if (finished) return;
      finish();
      if (session.ignoring) return;
      // rr ended without a final event: whether a request exists is not known.
      if (LIVE.has(session.state) && session.state !== "pending") {
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      }
    });
  }

  /** Stops reading rr and makes sure its child is gone: SIGTERM, then SIGKILL after the grace period. */
  private stop(session: Session): void {
    session.ignoring = true;
    if (session.child) killWithGrace(session.child);
  }

  private apply(session: Session, event: PairEvent): void {
    switch (event.type) {
      case "started":
      case "pending": {
        // Rule: a request still usable keeps the same link. A link already held is never replaced.
        if (session.link && session.code) {
          this.update(session, { state: "waiting", expiresAt: event.expiresAt ?? session.expiresAt, notice: undefined });
          return;
        }
        if (!event.link || !event.code) {
          // Pending, but rr did not give the link again: the person finishes in the tab already open.
          this.update(session, { state: "pending", expiresAt: event.expiresAt ?? undefined, notice: undefined });
          return;
        }
        if (!linkMatches(event.link, session.origin)) {
          this.stop(session);
          this.update(session, { state: "uncertain", notice: NOTICE.unexpectedAddress });
          return;
        }
        this.update(session, {
          state: "waiting",
          code: event.code,
          link: event.link,
          expiresAt: event.expiresAt ?? undefined,
          notice: undefined,
        });
        return;
      }
      case "paired":
        this.update(session, { state: "paired", account: event.account?.email ?? this.accounts.get(session.origin), notice: undefined });
        return;
      case "already_paired":
        this.update(session, { state: "already_paired", account: event.account?.email ?? this.accounts.get(session.origin) });
        return;
      case "expired":
        this.update(session, { state: "expired", notice: undefined });
        return;
      case "cancelled":
        this.update(session, { state: "cancelled", notice: undefined });
        return;
      case "refused": {
        let retryAt: string | undefined;
        if (event.retryAfterSeconds !== null) {
          // Any deadline a Date can hold is kept as given; only one beyond it is clamped, so nothing throws.
          const at = Date.now() + event.retryAfterSeconds * 1000;
          retryAt = new Date(Number.isFinite(at) && at <= MAX_DATE_MS ? at : MAX_DATE_MS).toISOString();
        }
        this.update(session, { state: "refused", retryAt });
        return;
      }
      case "unknown":
        this.stop(session);
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
        return;
    }
  }

  /** Cancel: asks rr to cancel. Only rr's confirmation makes it cancelled; else it is uncertain. */
  cancel(sessionId: string): { state: PairState } {
    const session = this.must(sessionId);
    if (session.state === "starting" && !session.child) {
      // Nothing was created at the service yet.
      this.update(session, { state: "cancelled" });
    } else if (session.child && LIVE.has(session.state)) {
      // rr's "cancelled" makes it cancelled. If rr exits without it (or is killed after the grace
      // period), the close handler makes it uncertain.
      killWithGrace(session.child);
    }
    return { state: session.state };
  }

  /** The read-only check for an uncertain session. It never starts a pairing. */
  async check(sessionId: string): Promise<{ state: PairState }> {
    const session = this.must(sessionId);
    if (!(session.state === "uncertain" || session.state === "pending")) return { state: session.state };
    const rev = ++session.checkRev;
    this.update(session, { state: "checking", notice: undefined });
    let status;
    try {
      status = parsePairStatus(await runStatus(session.origin, this.statusChildren, () => this.disposed));
    } catch {
      status = null;
    }
    // A final state reached meanwhile (rr said paired, say) wins over this check's older answer, and so
    // does a newer check.
    const now = session.state as PairState;
    if (now !== "checking" || session.checkRev !== rev) return { state: now };
    if (!status) this.update(session, { state: "uncertain", notice: NOTICE.checkFailed });
    else if (status.state === "paired") {
      this.update(session, { state: "paired", account: status.account?.email ?? this.accounts.get(session.origin) });
    } else if (status.state === "pending" && status.usable) {
      // Still usable: the same link when this process still holds it, else finish in the open tab.
      const expiresAt = status.expiresAt ?? session.expiresAt;
      this.update(session, { state: session.link && session.code ? "waiting" : "pending", expiresAt });
    } else {
      this.update(session, { state: "ended", notice: NOTICE.nothingPaired });
    }
    return { state: session.state };
  }

  /** "Get a new link": refused unless the session is confirmed ended. */
  async again(sessionId: string): Promise<{ sessionId: string }> {
    const session = this.must(sessionId);
    if (!ENDED_STATES.has(session.state)) {
      throw new PairError("A new link is offered only once the last one has ended.");
    }
    if (session.retryAt && Date.parse(session.retryAt) > Date.now()) {
      throw new PairError("Spacedock Review asked to wait before a new link.");
    }
    if (session.next) return { sessionId: session.next };
    // A new link never starts while the old rr is still running.
    this.stop(session);
    await session.exited;
    if (session.next) return { sessionId: session.next };
    const started = await this.start(session.origin);
    this.update(session, { next: started.sessionId });
    return { sessionId: started.sessionId };
  }

  private must(sessionId: string): Session {
    const session = this.sessions.get(sessionId);
    if (!session) throw new PairError("This pairing request is no longer tracked here.");
    return session;
  }

  /** Stops every rr child (the plugin is stopping). */
  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) this.stop(session);
    for (const child of this.statusChildren) killWithGrace(child);
  }
}

/** The link may only be an https address on the session's own origin. */
export function linkMatches(link: string, origin: string): boolean {
  try {
    const url = new URL(link);
    return url.protocol === "https:" && url.origin === origin;
  } catch {
    return false;
  }
}

/** Runs the read-only status check and returns its stdout. Never logs it. */
async function runStatus(origin: string, running: Set<ChildProcess>, disposed: () => boolean): Promise<string> {
  const args = statusArgs(origin);
  // A guard on the guard: the status argv must never be one that starts a pairing.
  if (startsPairing(args)) throw new PairError("refused: the status check would start a pairing");
  const rr = await findRr();
  // Unloaded during the lookup: dispose() could not see this check, so it must not start.
  if (disposed()) throw new PairError("rr could not check the pairing.");
  return new Promise((resolve, reject) => {
    const child = spawn(rr, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    running.add(child);
    child.once("close", () => running.delete(child));
    child.once("error", () => running.delete(child));
    let out = "";
    const timer = setTimeout(() => killWithGrace(child), PAIR_TIMING.statusTimeoutMs);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr?.resume();
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new PairError(error.message.includes("ENOENT") ? NOTICE.noRr : "rr could not check the pairing."));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new PairError("rr could not check the pairing."));
    });
  });
}

/** The daemon's sessions. */
export const pairSessions = new PairSessions();
