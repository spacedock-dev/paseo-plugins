// Pairing sessions: pairs this computer's device credential with the person's Spacedock Review account over
// the service's own API (/pair.md), and hands the comparison code and pairing link to the person's Paseo app
// over `pair.watch`, and to nothing else. Code and link live in this process's memory, and in the private
// pairing record in the plugin's state folder while a request may still be resumed. Nothing from the
// service is logged.
//
// Failure rules: a request that is still usable sends the person back to the same link; a request
// confirmed ended offers a new link; anything uncertain is checked first, read-only, and never resubmitted
// with new values: a retry sends the same saved request and key.
import { randomBytes } from "node:crypto";
import { lstat, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DONE_STATES,
  ENDED_STATES,
  type PairOverview,
  type PairState,
  type PairView,
} from "../shared/pair";
import { normalOrigin } from "../shared/review";
import { PLUGIN_VERSION } from "../shared/version";
import {
  canonicalOrigin,
  CredentialError,
  credentialHash,
  type DeviceCredential,
  ensureCredential,
  escapeOrigin,
  readPrivateFile,
} from "./credential";
import { acquireLock, LockBusy, privateDir } from "./lock";
import { stateDir } from "./relay";
import { ApiError, apiCall, errorCode, form, isFlag, isShape, isText, oneOf, readBinding, type Reply, type TakenBody } from "./review-api";
import { isObject } from "./strict-json";
import { names, PATHS, type ReplyBody } from "../shared/review-paths";

export class PairError extends Error {}

/** The capability this plugin pairs with: the person compares a code and presses Pair on the web page. */
export const CAPABILITY = "browser-unnamed-agent-pairing-v1";

/**
 * Waits, scaled for tests (`scale` 1 in the plugin). `createWindowMs` bounds retries of an unanswered
 * create: the original creation time plus 610 s, as the guide says.
 */
export const PAIR_TIMING = { scale: 1, createWindowMs: 610_000, maxBackoffMs: 60_000 };

/** The latest time a Date can hold; a refusal's wait past it (or not a number) is clamped to it. */
const MAX_DATE_MS = 8.64e15;

/** What this client tells the pairing page about itself. Honest names only: Paseo runs this plugin. */
export const PAIR_TUPLE = {
  client_id: "rr",
  host: "Paseo",
  agent: "spacedock-review",
  version: PLUGIN_VERSION,
  agent_name: "Paseo",
  controller: "user",
} as const;

/** Calls `push` and swallows what it throws: one failing listener never stops the pairing. */
function safely<T>(push: (value: T) => void, value: T): void {
  try {
    push(value);
  } catch {
    // A listener's own failure is its own.
  }
}

const NOTICE = {
  unexpectedAddress: "Spacedock Review gave an unexpected address; nothing was opened.",
  noFinal: "Not sure whether this computer was paired.",
  untracked: "This pairing request is no longer tracked here.",
  checkFailed: "Could not check. Nothing new was started.",
  nothingPaired: "Nothing was paired.",
  unreachable: "Could not reach Spacedock Review. Nothing was started.",
  noPairing: "This Spacedock Review does not offer pairing from Paseo.",
  otherPending:
    "Another pairing request for this computer is still open. Finish it in its browser tab, or wait until it ends.",
  changed: "The pairing request changed on the page, so it ended. Nothing was paired.",
  failed: "Spacedock Review could not finish pairing. Nothing was paired.",
  otherPaseo: "Another Paseo on this computer is pairing with this service now. Check again in a moment.",
  stateDir: "The plugin's state folder is not private, so pairing did not start. Nothing was started.",
  timeUp: "The code's time is up. Check again to see whether the request ended.",
} as const;

/** The private pairing record: the frozen request, its key, and the service's answer once there is one. */
interface PairRecord {
  origin: string;
  capability: string;
  credentialHash: string;
  tuple: typeof PAIR_TUPLE;
  key: string;
  createdAt: number;
  /** Set from a Retry-After before waiting it out: no create request is sent before this time (ms since 1970). */
  retryNotBefore?: number;
  intent?: { handle: string; uri: string; code: string; expiresAt: number; interval: number };
}

const recordDir = () => join(stateDir(), "pairing");
/**
 * A record's file name. The `pair-` prefix means it can never be a credential's name (those start with the
 * escaped scheme), so no mistake in folders can make the plugin write or delete a credential here.
 */
const recordName = (origin: string) => `pair-${escapeOrigin(origin)}`;
const recordFile = (origin: string) => join(recordDir(), recordName(origin));

/** The plugin's pairing folder, checked: a real folder of this user, mode 700, as is the state folder above it. */
async function pairingDir(): Promise<string> {
  return privateDir(stateDir(), recordDir());
}

function isRecord(origin: string, raw: unknown): raw is PairRecord {
  if (!isObject(raw)) return false;
  return (
    raw.origin === origin &&
    raw.capability === CAPABILITY &&
    typeof raw.key === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(raw.key) &&
    typeof raw.credentialHash === "string" &&
    typeof raw.createdAt === "number" &&
    (raw.retryNotBefore === undefined || typeof raw.retryNotBefore === "number") &&
    isObject(raw.tuple)
  );
}

async function loadRecord(origin: string): Promise<PairRecord | null> {
  try {
    await pairingDir();
    const bytes = await readPrivateFile(recordFile(origin));
    if (!bytes) return null;
    const raw = JSON.parse(bytes.toString("utf8")) as unknown;
    return isRecord(origin, raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Creates the record only when none exists (`wx`): an existing one is reconciled, never replaced. */
async function createRecord(record: PairRecord): Promise<boolean> {
  await pairingDir();
  try {
    const handle = await open(recordFile(record.origin), "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(record));
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function saveRecord(record: PairRecord): Promise<void> {
  await pairingDir();
  const file = recordFile(record.origin);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(record), { mode: 0o600, flag: "wx" });
  await rename(tmp, file);
}

/**
 * Spent or ended material is deleted once no recovery needs it: only from the checked pairing folder, and only
 * a regular file that reads back as this origin's pairing record.
 */
async function dropRecord(origin: string): Promise<void> {
  try {
    await pairingDir();
    const file = recordFile(origin);
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile()) return;
    const bytes = await readPrivateFile(file);
    if (!bytes || !isRecord(origin, JSON.parse(bytes.toString("utf8")))) return;
    await unlink(file);
  } catch {
    // Not there, not ours, or not safe to touch: left as it is.
  }
}

interface Metadata {
  device: string;
  token: string;
  revocation: string;
  binding: string;
}

/** The service's pairing metadata, every endpoint checked to be on the same origin before any is used. */
async function fetchMetadata(origin: string): Promise<Metadata> {
  const reply = await apiCall(origin, "GET", PATHS.pairingMetadata, {});
  if (reply.status !== 200 || !isShape(reply.body)) throw new PairError(NOTICE.noPairing);
  const m = reply.body;
  const endpoint = (value: string | undefined): value is string =>
    typeof value === "string" && value.startsWith(`${origin}/`) && !/[?#@]/.test(value);
  const list = (value: readonly string[] | undefined, item: string) => Array.isArray(value) && value.includes(item);
  const caps = m.subspace_pairing_capabilities_supported;
  const { device_authorization_endpoint: device, token_endpoint: token, revocation_endpoint: revocation, binding_endpoint: binding } = m;
  if (
    !(
      m.issuer === origin &&
      endpoint(device) &&
      endpoint(token) &&
      endpoint(revocation) &&
      endpoint(binding) &&
      list(m.grant_types_supported, "urn:ietf:params:oauth:grant-type:device_code") &&
      list(m.scopes_supported, "pair") &&
      list(m.token_endpoint_auth_methods_supported, "subspace_device_credential") &&
      Array.isArray(caps) &&
      caps.every((c) => typeof c === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(c) && c.length <= 128) &&
      new Set(caps).size === caps.length &&
      caps.includes(CAPABILITY)
    )
  ) {
    throw new PairError(NOTICE.noPairing);
  }
  return { device, token, revocation, binding };
}

const intOf = (value: number | undefined, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

/** The create reply, checked as /pair.md lists. Null when anything is off. */
function intentOf(origin: string, body: TakenBody<"POST", typeof PATHS.pairIntent> | null): PairRecord["intent"] | null {
  if (!isShape(body)) return null;
  const expiresIn = intOf(body.expires_in, 1, 600);
  const interval = intOf(body.interval, 5, Number.MAX_SAFE_INTEGER);
  const { intent_handle: handle, intent_uri: uri, user_code: code } = body;
  if (
    !(
      body.pairing_mode === CAPABILITY &&
      isText(handle) &&
      /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(handle) &&
      isText(uri) &&
      uri.startsWith(`${origin}/pair/intent/`) &&
      /^[A-Za-z0-9_-]{32}$/.test(uri.slice(`${origin}/pair/intent/`.length)) &&
      isText(code) &&
      /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(code) &&
      expiresIn !== null &&
      interval !== null &&
      body.terminal === false &&
      body.deadline_phase === "approval" &&
      oneOf(body.status, ["awaiting_start", "armed", "awaiting_approval", "approved"])
    )
  ) {
    return null;
  }
  return { handle, uri, code, expiresAt: Date.now() + expiresIn * 1000, interval };
}

type StatusAnswer =
  | { kind: "waiting"; expiresIn: number; interval: number }
  | { kind: "approved"; expiresIn: number; interval: number }
  | { kind: "bound" }
  | { kind: "ended"; state: PairState; notice?: string }
  | { kind: "unknown" };

/** One status reply as a state, checking the whole status/terminal/phase/reason combination. */
function statusOf(body: ReplyBody<"POST", typeof PATHS.pairIntentStatus, 200> | null): StatusAnswer {
  if (!isShape(body)) return { kind: "unknown" };
  const expiresIn = intOf(body.expires_in, 0, 600);
  const interval = intOf(body.interval, 5, Number.MAX_SAFE_INTEGER);
  // `terminal` and `status` are read from `body` each time, so each check leaves only the shapes it fits.
  // A request that has not ended has no reason: that it is absent is checked, and it is never read here.
  if (!names(body, "reason") && body.terminal === false && expiresIn !== null && interval !== null) {
    if (body.deadline_phase === "approval" && oneOf(body.status, ["awaiting_start", "armed", "awaiting_approval"])) {
      return { kind: "waiting", expiresIn, interval };
    }
    if (body.deadline_phase === "binding" && body.status === "approved") return { kind: "approved", expiresIn, interval };
  }
  if (body.terminal !== true) return { kind: "unknown" };
  // An ended request: `reason` is read from the shape its status picks, and from no other.
  if (body.status === "bound" && body.reason === "bound") return { kind: "bound" };
  if (body.status === "cancelled" && oneOf(body.reason, ["browser_cancelled", "client_stopped", "client_declined"])) {
    return { kind: "ended", state: "cancelled" };
  }
  if (body.status === "expired" && oneOf(body.reason, ["approval_deadline", "binding_deadline"])) {
    return { kind: "ended", state: "expired" };
  }
  if (body.status === "changed") return { kind: "ended", state: "ended", notice: NOTICE.changed };
  if (body.status === "failed") return { kind: "ended", state: "ended", notice: NOTICE.failed };
  return { kind: "unknown" };
}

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
  /** The run was started for this session (once, when the first client watches). */
  started: boolean;
  /** Stops this session's waits and requests. */
  abort: AbortController;
  /** Resolves once the session's run has stopped (at once when there is none). */
  done: Promise<void>;
  /** Bumped by each status check; a check's answer applies only while its own revision is current. */
  checkRev: number;
  createdAt: number;
}

type Listener = (view: PairView) => void;

const LIVE: ReadonlySet<PairState> = new Set(["starting", "waiting", "pending", "checking", "uncertain"]);

class Stopped extends Error {}

/** Every pairing session of this daemon, at most one live per origin. */
export class PairSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly overviewListeners = new Set<(overview: PairOverview) => void>();
  private readonly accounts = new Map<string, string>();
  private latest: string | null = null;
  /** Set by dispose(): no request is sent after it. */
  private disposed = false;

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
   * Starts a pairing for `origin`, or hands back the live one: a second start while a session is live never
   * starts a second request. Nothing is sent until a client watches the session.
   */
  async start(originInput: string): Promise<{ sessionId: string; origin: string; reused: boolean }> {
    const origin = normalOrigin(originInput.trim());
    if (!origin || !canonicalOrigin(origin)) throw new PairError("Give the Spacedock Review address as https://<host>.");
    const live = this.liveFor(origin);
    if (live) return { sessionId: live.id, origin, reused: true };
    const session = this.create(origin);
    return { sessionId: session.id, origin, reused: false };
  }

  private create(origin: string, id: string = `ps_${randomBytes(12).toString("base64url")}`): Session {
    const session: Session = {
      id,
      origin,
      state: "starting",
      started: false,
      abort: new AbortController(),
      done: Promise.resolve(),
      checkRev: 0,
      createdAt: Date.now(),
    };
    this.sessions.set(id, session);
    this.latest = id;
    this.emitOverview();
    return session;
  }

  /**
   * Sends the session's view now and on every change, until `signal` aborts. The first watch of a starting
   * session runs it. A session this daemon does not know (it restarted) is uncertain: it is checked, never
   * restarted.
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
        started: true,
        abort: new AbortController(),
        done: Promise.resolve(),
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
    if (session.state === "starting" && !session.started) this.begin(session, () => this.run(session));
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
    // Once nothing is live, the code and link are no use to anyone: drop them from memory.
    if (!LIVE.has(session.state)) {
      delete session.code;
      delete session.link;
      session.abort.abort();
    }
    if (DONE_STATES.has(session.state) && session.account) this.accounts.set(session.origin, session.account);
    const view = this.view(session.id);
    if (view) for (const push of this.listeners.get(session.id) ?? []) safely(push, view);
    this.emitOverview();
  }

  /** Runs `work` as this session's one run; an unexpected failure makes it uncertain. */
  /**
   * Runs `work` as this session's one run, holding the origin's pairing lock throughout, so no other run here
   * or in another Paseo on this computer resumes, exchanges, binds or cleans up the same request meanwhile. An
   * unexpected failure makes it uncertain.
   */
  private begin(session: Session, work: () => Promise<void>): void {
    session.started = true;
    session.done = (async () => {
      // Earlier runs for this origin are stopped and waited for first: they hold the lock until they end.
      for (const s of this.sessions.values()) {
        if (s !== session && s.origin === session.origin && (s.next || !LIVE.has(s.state))) s.abort.abort();
      }
      const earlier = [...this.sessions.values()].filter((s) => s !== session && s.origin === session.origin);
      await Promise.all(earlier.map((s) => s.done));
      if (this.disposed || session.abort.signal.aborted) return;
      await this.locked(session, work);
    })().catch(() => {
      if (LIVE.has(session.state) && !session.abort.signal.aborted) {
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      }
    });
  }

  /** Runs `work` under the origin's pairing lock; a busy lock or an unsafe state folder ends it at once. */
  private async locked(session: Session, work: () => Promise<void>): Promise<void> {
    let release: () => Promise<void>;
    try {
      release = await acquireLock(await pairingDir(), recordName(session.origin));
    } catch (error) {
      if (error instanceof LockBusy) this.update(session, { state: "uncertain", notice: NOTICE.otherPaseo });
      else this.update(session, { state: "unavailable", notice: NOTICE.stateDir });
      return;
    }
    try {
      await work();
    } finally {
      await release();
    }
  }

  /** Throws Stopped once the session was cancelled, ended or the plugin stopped. */
  private guard(session: Session): void {
    if (this.disposed || session.abort.signal.aborted) throw new Stopped();
  }

  /** Waits `seconds` (scaled), or stops early when the session stops. */
  private async wait(session: Session, seconds: number): Promise<void> {
    this.guard(session);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, seconds * 1000 * PAIR_TIMING.scale);
      session.abort.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
    this.guard(session);
  }

  private async run(session: Session): Promise<void> {
    // begin() has already stopped and waited for earlier runs for this origin, and holds its lock.
    if (this.disposed || session.state !== "starting" || this.liveFor(session.origin) !== session) return;
    const { origin } = session;

    let credential: DeviceCredential;
    try {
      credential = await ensureCredential(origin);
    } catch (error) {
      const why = error instanceof CredentialError ? error.message : "The device credential could not be prepared.";
      this.update(session, { state: "unavailable", notice: `${why} Nothing was started.` });
      return;
    }
    this.guard(session);
    let bound: boolean;
    try {
      bound = await readBinding(origin, credential);
    } catch (error) {
      this.update(session, { state: "ended", notice: error instanceof ApiError && error.status ? error.message : NOTICE.unreachable });
      return;
    }
    this.guard(session);
    if (bound) {
      await dropRecord(origin);
      this.update(session, { state: "already_paired", account: this.accounts.get(origin) });
      return;
    }
    let metadata: Metadata;
    try {
      metadata = await fetchMetadata(origin);
    } catch (error) {
      this.update(session, { state: "ended", notice: error instanceof PairError ? error.message : NOTICE.unreachable });
      return;
    }
    this.guard(session);

    const hash = await credentialHash(origin);
    let record = await loadRecord(origin);
    // A record made with another credential cannot be resumed with this one.
    if (record && (record.credentialHash !== hash || record.capability !== CAPABILITY)) {
      await dropRecord(origin);
      record = null;
    }
    if (record?.intent) {
      // A request from before: resume it while it is still usable; start over only once it has ended.
      const answer = await this.status(origin, credential, record.intent.handle).catch(() => null);
      this.guard(session);
      if (answer?.kind === "waiting") {
        record.intent.expiresAt = Date.now() + answer.expiresIn * 1000;
        await this.waitForApproval(session, credential, metadata, record);
        return;
      }
      if (answer?.kind === "approved") {
        await this.finish(session, credential, metadata, record, answer.interval);
        return;
      }
      if (answer?.kind === "bound") {
        await dropRecord(origin);
        this.update(session, { state: "paired", account: this.accounts.get(origin) });
        return;
      }
      if (answer === null || answer.kind === "unknown") {
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
        return;
      }
      await dropRecord(origin);
      record = null;
    }
    if (!record) {
      record = {
        origin,
        capability: CAPABILITY,
        credentialHash: hash,
        tuple: { ...PAIR_TUPLE },
        key: randomBytes(32).toString("base64url"),
        createdAt: Date.now(),
      };
      if (!(await createRecord(record))) {
        // Another run made one between the load and now: reconcile it on the next try, never replace it.
        this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
        return;
      }
    }
    await this.createIntent(session, credential, metadata, record);
  }

  /** POST /api/pair/intent with the saved tuple and key; retried only with the same, within the window. */
  private async createIntent(session: Session, credential: DeviceCredential, metadata: Metadata, record: PairRecord): Promise<void> {
    const { origin } = session;
    let backoff = 5;
    const windowEnd = record.createdAt + PAIR_TIMING.createWindowMs * PAIR_TIMING.scale;
    const refuseUntil = (at: number) =>
      this.update(session, {
        state: "refused",
        retryAt: new Date(Number.isFinite(at) && at <= MAX_DATE_MS ? at : MAX_DATE_MS).toISOString(),
      });
    for (;;) {
      this.guard(session);
      // A wait the service asked for holds across calls and restarts: nothing is sent before it ends.
      const notBefore = record.retryNotBefore ?? 0;
      if (Date.now() < notBefore) {
        if (notBefore > windowEnd) {
          refuseUntil(notBefore);
          return;
        }
        await this.wait(session, (notBefore - Date.now()) / 1000 / PAIR_TIMING.scale);
        continue;
      }
      let reply: Reply<"POST", typeof PATHS.pairIntent> | null = null;
      try {
        reply = await apiCall(origin, "POST", PATHS.pairIntent, {
          credential,
          headers: { "Idempotency-Key": record.key },
          body: form({ ...record.tuple }),
        });
      } catch {
        reply = null;
      }
      this.guard(session);
      if (reply && (reply.status === 200 || reply.status === 201)) {
        const intent = intentOf(origin, reply.body);
        if (!intent) {
          this.update(session, { state: "uncertain", notice: NOTICE.unexpectedAddress });
          return;
        }
        record.intent = intent;
        await saveRecord(record);
        await this.waitForApproval(session, credential, metadata, record);
        return;
      }
      const code = reply ? errorCode(reply) : null;
      const retryable = !reply || reply.status >= 500 || reply.status === 429;
      if (!retryable && reply) {
        // A definite refusal: nothing was created with this key.
        await dropRecord(origin);
        if (code === "request_pending") {
          this.update(session, { state: "ended", notice: NOTICE.otherPending });
        } else if (code === "idempotency_key_reused" || code === "invalid_grant") {
          this.update(session, { state: "ended", notice: NOTICE.nothingPaired });
        } else {
          this.update(session, { state: "refused" });
        }
        return;
      }
      // A Retry-After is honoured in full, never shortened; without one, back off from 5 s up to 60 s.
      const wait = reply?.retryAfter != null ? reply.retryAfter : Math.min(Math.max(backoff, 5), PAIR_TIMING.maxBackoffMs / 1000);
      if (reply?.retryAfter != null) {
        // Saved before waiting, so a stop, a restart or another Paseo still keeps to the service's wait.
        const at = Date.now() + reply.retryAfter * 1000 * PAIR_TIMING.scale;
        record.retryNotBefore = Number.isFinite(at) ? Math.min(at, MAX_DATE_MS) : MAX_DATE_MS;
        await saveRecord(record);
      }
      if (Date.now() + wait * 1000 * PAIR_TIMING.scale > windowEnd) {
        // Out of time before the service's wait is over: stop, keeping the saved request and key, so the next
        // try (after the wait) resends the same request rather than a new one.
        if (reply?.status === 429 && reply.retryAfter !== null) {
          refuseUntil(Date.now() + reply.retryAfter * 1000);
        } else {
          // Create may have succeeded with its answer lost: keep the record for an explicit resume.
          this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
        }
        return;
      }
      await this.wait(session, wait);
      backoff = Math.min(backoff * 2, PAIR_TIMING.maxBackoffMs / 1000);
    }
  }

  private async status(origin: string, credential: DeviceCredential, handle: string): Promise<StatusAnswer & { slowDown?: boolean; retryAfter?: number | null }> {
    const reply = await apiCall(origin, "POST", PATHS.pairIntentStatus, {
      credential,
      body: form({ intent_handle: handle }),
    });
    if (reply.status === 200) return statusOf(reply.body);
    const code = errorCode(reply);
    if (code === "slow_down") return { kind: "unknown", slowDown: true, retryAfter: reply.retryAfter };
    if (code === "invalid_grant") return { kind: "ended", state: "ended", notice: NOTICE.nothingPaired };
    throw new ApiError("status refused", reply.status, code, reply.retryAfter);
  }

  /** Shows the code and link, then polls status no sooner than each interval, within the original deadline. */
  private async waitForApproval(session: Session, credential: DeviceCredential, metadata: Metadata, record: PairRecord): Promise<void> {
    const intent = record.intent!;
    // A monotonic deadline: a clock change cannot stretch or cut the wait.
    const deadline = performance.now() + (intent.expiresAt - Date.now()) * PAIR_TIMING.scale;
    if (!linkFits(intent.uri, session.origin)) {
      this.update(session, { state: "uncertain", notice: NOTICE.unexpectedAddress });
      return;
    }
    this.update(session, {
      state: "waiting",
      code: intent.code,
      link: intent.uri,
      expiresAt: new Date(intent.expiresAt).toISOString(),
      notice: undefined,
    });
    let interval = intent.interval;
    for (;;) {
      if (performance.now() + interval * 1000 * PAIR_TIMING.scale >= deadline) {
        // No poll past the deadline. Whether the request ended is read by Check again; the record is kept
        // for that, never deleted on a guess.
        this.update(session, { state: "uncertain", notice: NOTICE.timeUp });
        return;
      }
      await this.wait(session, interval);
      let answer;
      try {
        answer = await this.status(session.origin, credential, intent.handle);
      } catch (error) {
        // A refused or lost poll is tried again, no sooner than the interval or the service's Retry-After.
        if (error instanceof ApiError && error.retryAfter !== null) interval = Math.max(interval, error.retryAfter);
        continue;
      }
      this.guard(session);
      if (answer.slowDown) {
        interval = Math.max(interval + 5, answer.retryAfter ?? 0);
        continue;
      }
      switch (answer.kind) {
        case "waiting":
          interval = Math.max(answer.interval, interval);
          continue;
        case "approved":
          return this.finish(session, credential, metadata, record, answer.interval);
        case "bound":
          await dropRecord(session.origin);
          this.update(session, { state: "paired", account: this.accounts.get(session.origin) });
          return;
        case "ended":
          await dropRecord(session.origin);
          this.update(session, { state: answer.state, notice: answer.notice });
          return;
        default:
          this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
          return;
      }
    }
  }

  /** After approval: the child request, one token exchange, one bind. Anything ambiguous is uncertain. */
  private async finish(
    session: Session,
    credential: DeviceCredential,
    metadata: Metadata,
    record: PairRecord,
    interval: number,
  ): Promise<void> {
    const { origin } = session;
    const handle = record.intent!.handle;
    // The person pressed Pair: the code and link are no longer needed on the card.
    this.update(session, { state: "pending", code: undefined, link: undefined, notice: undefined });
    const child = await apiCall({ discovered: metadata.device }, "POST", PATHS.pairDeviceAuthorization, {
      credential,
      body: form({ intent_handle: handle, ...record.tuple }),
    });
    this.guard(session);
    if (child.status !== 200 || !isShape(child.body)) {
      this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      return;
    }
    const c = child.body;
    if (
      !names(c, "pairing_mode") ||
      c.pairing_mode !== CAPABILITY ||
      c.intent_handle !== handle ||
      c.user_code !== record.intent!.code ||
      c.verification_uri !== `${origin}/pair` ||
      !isText(c.device_code) ||
      !c.device_code ||
      intOf(c.expires_in, 1, 600) === null ||
      intOf(c.interval, 5, Number.MAX_SAFE_INTEGER) === null ||
      c.deadline_phase !== "binding"
    ) {
      this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      return;
    }
    const deviceCode = c.device_code;
    let wait = Math.max(intOf(c.interval, 5, Number.MAX_SAFE_INTEGER)!, interval);
    const deadline = performance.now() + intOf(c.expires_in, 1, 600)! * 1000 * PAIR_TIMING.scale;
    let token: Reply<"POST", typeof PATHS.pairToken> | null = null;
    for (;;) {
      if (performance.now() + wait * 1000 * PAIR_TIMING.scale >= deadline) break;
      await this.wait(session, wait);
      try {
        token = await apiCall({ discovered: metadata.token }, "POST", PATHS.pairToken, {
          credential,
          body: form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode }),
        });
      } catch {
        token = null;
        break;
      }
      this.guard(session);
      const code = token.status === 400 ? errorCode(token) : null;
      if (code === "authorization_pending") continue;
      if (code === "slow_down") {
        wait = Math.max(wait + 5, token.retryAfter ?? 0);
        continue;
      }
      break;
    }
    if (!token || token.status >= 500 || token.status === 429) {
      // A lost or ambiguous token answer is not replayed: cancel the request and see which outcome won.
      await this.cancelAt(metadata, credential, handle).catch(() => {});
      await this.settle(session, credential, handle);
      return;
    }
    if (token.status !== 200) {
      await dropRecord(origin);
      const code = errorCode(token);
      this.update(session, { state: code === "expired_token" ? "expired" : code === "access_denied" ? "cancelled" : "ended", notice: undefined });
      return;
    }
    const t = token.body;
    if (
      !isShape(t) ||
      names(t, "for") ||
      !names(t, "pairing_mode") ||
      t.pairing_mode !== CAPABILITY ||
      t.intent_handle !== handle ||
      t.token_type !== "Bearer" ||
      t.scope !== "pair" ||
      !isText(t.access_token) ||
      !t.access_token ||
      intOf(t.expires_in, 1, Number.MAX_SAFE_INTEGER) === null ||
      !isShape(t.account) ||
      !isText(t.account.email) ||
      !t.account.email ||
      !isText(t.account.name)
    ) {
      this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      return;
    }
    const account = t.account.email;
    let bind: Reply<"POST", typeof PATHS.deviceBinding> | null = null;
    try {
      bind = await apiCall({ discovered: metadata.binding }, "POST", PATHS.deviceBinding, { credential, body: form({ access_token: t.access_token }) });
    } catch {
      bind = null;
    }
    if (bind?.status === 200 && isShape(bind.body) && bind.body.bound === true && isFlag(bind.body.already)) {
      await dropRecord(origin);
      this.update(session, { state: "paired", account });
      return;
    }
    if (bind && bind.status < 500 && bind.status !== 429 && bind.status !== 200) {
      await dropRecord(origin);
      this.update(session, { state: "ended", notice: NOTICE.failed });
      return;
    }
    // Ambiguous: read the binding, never bind again.
    await this.settle(session, credential, handle, account);
  }

  private async cancelAt(metadata: Metadata | null, credential: DeviceCredential, handle: string, origin?: string): Promise<boolean> {
    const at = metadata ? { discovered: metadata.revocation } : origin!;
    const reply = await apiCall(at, "POST", PATHS.pairCancel, { credential, body: form({ intent_handle: handle, reason: "stopped" }) });
    return reply.status === 200 && isShape(reply.body) && reply.body.ok === true;
  }

  /** Reads the binding and the request's status to see which outcome won. Read-only. */
  private async settle(session: Session, credential: DeviceCredential, handle: string, account?: string): Promise<void> {
    const { origin } = session;
    const bound = await readBinding(origin, credential).catch(() => null);
    if (bound === true) {
      await dropRecord(origin);
      this.update(session, { state: "paired", account: account ?? this.accounts.get(origin) });
      return;
    }
    const answer = await this.status(origin, credential, handle).catch(() => null);
    if (bound === false && answer?.kind === "ended") {
      await dropRecord(origin);
      this.update(session, { state: answer.state, notice: answer.notice });
      return;
    }
    this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
  }

  /** Cancel: asks the service to cancel. Only its confirmed status makes it cancelled; else it is uncertain. */
  async cancel(sessionId: string): Promise<{ state: PairState }> {
    const session = this.must(sessionId);
    if (!LIVE.has(session.state)) return { state: session.state };
    const wasStarting = session.state === "starting";
    session.abort.abort();
    await session.done;
    session.abort = new AbortController();
    // The run has released the origin's lock; the cancel holds it for its own requests and clean-up.
    await this.locked(session, () => this.cancelHeld(session, wasStarting));
    return { state: session.state };
  }

  private async cancelHeld(session: Session, wasStarting: boolean): Promise<void> {
    const record = await loadRecord(session.origin);
    if (!record?.intent && (wasStarting || !record)) {
      // Nothing was created at the service yet (or nothing is known to be).
      if (record) await dropRecord(session.origin);
      this.update(session, { state: "cancelled" });
      return;
    }
    let credential: DeviceCredential | null = null;
    try {
      credential = await ensureCredential(session.origin);
    } catch {
      credential = null;
    }
    if (!credential || !record?.intent) {
      this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
      return;
    }
    await this.cancelAt(null, credential, record.intent.handle, session.origin).catch(() => false);
    const answer = await this.status(session.origin, credential, record.intent.handle).catch(() => null);
    if (answer?.kind === "ended") {
      await dropRecord(session.origin);
      this.update(session, { state: answer.state === "ended" ? "cancelled" : answer.state, notice: undefined });
    } else if (answer?.kind === "bound") {
      await dropRecord(session.origin);
      this.update(session, { state: "paired", account: this.accounts.get(session.origin) });
    } else {
      this.update(session, { state: "uncertain", notice: NOTICE.noFinal });
    }
  }

  /** The read-only check for an uncertain or pending session. It never starts a new request. */
  async check(sessionId: string): Promise<{ state: PairState }> {
    const session = this.must(sessionId);
    if (!(session.state === "uncertain" || session.state === "pending")) return { state: session.state };
    const rev = ++session.checkRev;
    // Stop any run still going for this session before checking.
    session.abort.abort();
    await session.done;
    session.abort = new AbortController();
    this.update(session, { state: "checking", notice: undefined });
    let next: Partial<Session> = { state: "uncertain", notice: NOTICE.checkFailed };
    let resume: { credential: DeviceCredential; record: PairRecord; approved?: number } | null = null;
    // The check holds the origin's lock while it reads and cleans up; a resumed run takes it again.
    let release: (() => Promise<void>) | null = null;
    try {
      release = await acquireLock(await pairingDir(), recordName(session.origin));
    } catch (error) {
      next = error instanceof LockBusy ? { state: "uncertain", notice: NOTICE.otherPaseo } : { state: "unavailable", notice: NOTICE.stateDir };
    }
    if (release) try {
      const credential = await ensureCredential(session.origin);
      const record = await loadRecord(session.origin);
      if (await readBinding(session.origin, credential)) {
        await dropRecord(session.origin);
        next = { state: "paired", account: this.accounts.get(session.origin) };
      } else if (!record?.intent) {
        if (record) {
          // A create whose answer was lost: the saved request can be resent with its key, not replaced.
          next = { state: "uncertain", notice: NOTICE.noFinal };
          resume = { credential, record };
        } else next = { state: "ended", notice: NOTICE.nothingPaired };
      } else {
        const answer = await this.status(session.origin, credential, record.intent.handle);
        if (answer.kind === "waiting") {
          record.intent.expiresAt = Date.now() + answer.expiresIn * 1000;
          next = { state: "waiting" };
          resume = { credential, record };
        } else if (answer.kind === "approved") {
          next = { state: "pending" };
          resume = { credential, record, approved: answer.interval };
        } else if (answer.kind === "bound") {
          await dropRecord(session.origin);
          next = { state: "paired", account: this.accounts.get(session.origin) };
        } else if (answer.kind === "ended") {
          await dropRecord(session.origin);
          next = { state: "ended", notice: NOTICE.nothingPaired };
        } else next = { state: "uncertain", notice: NOTICE.checkFailed };
      }
    } catch {
      next = { state: "uncertain", notice: NOTICE.checkFailed };
    } finally {
      await release();
    }
    // A newer check, or a final state reached meanwhile, wins over this one.
    if ((session.state as PairState) !== "checking" || session.checkRev !== rev) return { state: session.state };
    if (resume && !this.disposed) {
      const { credential, record, approved } = resume;
      this.update(session, { state: next.state === "waiting" ? "starting" : "pending", notice: undefined });
      this.begin(session, async () => {
        const metadata = await fetchMetadata(session.origin);
        if (approved !== undefined) await this.finish(session, credential, metadata, record, approved);
        else if (record.intent) await this.waitForApproval(session, credential, metadata, record);
        else await this.createIntent(session, credential, metadata, record);
      });
      return { state: session.state };
    }
    this.update(session, next);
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
    await session.done;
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

  /** Stops every session's waits and requests (the plugin is stopping). Saved records stay for a resume. */
  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) session.abort.abort();
  }
}

/** The pairing link may only be on the session's own origin, under /pair/intent/. */
export function linkFits(link: string, origin: string): boolean {
  try {
    const url = new URL(link);
    return url.origin === origin && url.pathname.startsWith("/pair/intent/") && !url.search && !url.hash && !url.username;
  } catch {
    return false;
  }
}

/** The daemon's sessions. */
export const pairSessions = new PairSessions();
