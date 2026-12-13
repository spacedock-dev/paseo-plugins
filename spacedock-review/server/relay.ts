// Talks to a Spacedock Review (Relay) deployment as a Room reviewer, and as the publisher when this
// computer's rr device published the Briefing. Every credential stays in this file's process: the
// Room session cookie and CSRF token, and the device secret. None of them is logged, returned to
// the client, or put in an error message.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  isBlankQuote,
  MAX_QUOTE_LENGTH,
  MAX_REVIEW_IMAGES,
  QUOTE_TOO_LONG,
  type ReviewComment,
  type ReviewImage,
  type ReviewSnapshot,
} from "../shared/review";
import { hasShareShape, isShareUrl, type LinkRefusal, linkRefusalIn, notReviewOriginMessage, refusalMessage } from "../shared/review";
import { names, type OkStatusOf, PATHS, type ReplyBody, replyJson, reviewUrl } from "../shared/review-paths";

/**
 * One review's Room session, stored under the share link the person opened. When the service redirected
 * that link, `target` is where the Room really is: requests for the review go there. `target` is never
 * accepted as a link of its own.
 */
interface RoomSession {
  cookie: string;
  csrf: string;
  target?: string;
}

/** A stored entry as this version writes it, or null. Anything else (an older shape) is dropped. */
function sessionOf(link: string, value: unknown): RoomSession | null {
  if (!value || typeof value !== "object") return null;
  if (Object.keys(value).some((key) => key !== "cookie" && key !== "csrf" && key !== "target")) return null;
  const { cookie, csrf, target } = value as Record<string, unknown>;
  if (typeof cookie !== "string" || typeof csrf !== "string") return null;
  if (target === undefined) return { cookie, csrf };
  if (typeof target !== "string" || !hasShareShape(target) || !hasShareShape(link)) return null;
  // A redirect keeps the share id; a target with another one is not this review's.
  if (new URL(target).pathname !== new URL(link).pathname) return null;
  return { cookie, csrf, target };
}

// Paths are computed per call so XDG_STATE_HOME is read when they are used, not at import.
// A blank XDG_STATE_HOME counts as unset, as rr and the service's guide read it.
export function stateHome(): string {
  const xdg = process.env.XDG_STATE_HOME;
  return xdg && xdg.trim() ? xdg : join(homedir(), ".local", "state");
}

/** This plugin's own state directory. */
export function stateDir(): string {
  return join(stateHome(), "paseo-spacedock-review");
}

function sessionsFile(): string {
  return join(stateDir(), "sessions.json");
}

/** Where rr keeps its device credentials, one `<encoded origin>.json` per paired Review origin. */
export function rrCredentialDir(): string {
  return join(stateHome(), "subspace", "relay");
}

/**
 * The Review origins rr on this computer is paired with: one credential file per origin. Read from disk
 * on every call, so a pairing made while Paseo runs counts at once.
 */
export async function pairedOrigins(): Promise<string[]> {
  try {
    const entries = await readdir(rrCredentialDir(), { withFileTypes: true });
    return entries
      // A credential is a regular file; a folder or link with such a name pairs nothing.
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .map((n) => {
        try {
          return decodeURIComponent(n.slice(0, -5));
        } catch {
          return "";
        }
      })
      .filter((o) => /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(o))
      .sort();
  } catch {
    return [];
  }
}

let sessions: Map<string, RoomSession> | null = null;

async function loadSessions(): Promise<Map<string, RoomSession>> {
  if (sessions) return sessions;
  try {
    const raw = JSON.parse(await readFile(sessionsFile(), "utf8")) as Record<string, unknown>;
    sessions = new Map();
    for (const [link, value] of Object.entries(raw ?? {})) {
      const session = sessionOf(link, value);
      if (session) sessions.set(link, session);
    }
  } catch {
    sessions = new Map();
  }
  return sessions;
}

async function saveSessions(): Promise<void> {
  if (!sessions) return;
  const file = sessionsFile();
  await mkdir(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600);
}

/**
 * What kind of failure stopped a request to Review. Outside this process (an agent tool's result, the
 * panel's RPC errors) a failure is told only by its kind, in fixed words: what a server answered (a body,
 * a status text, a header such as Retry-After) and an error's own message can carry the session cookie.
 */
export type FailureKind = "bad-link" | "unknown-server" | "revoked-or-expired" | "rate-limited" | "service" | "no-connection";

/** The kinds a ReviewError carries. A failure with no ReviewError stopped the request on the way. */
export type ReviewErrorKind = Exclude<FailureKind, "no-connection">;

/** Why a request to Review failed: one fixed reason per kind, completed by a lead such as "Could not read the review". */
export const FAILURE_REASONS: Record<FailureKind, string> = {
  "bad-link": "the link is not a Spacedock Review share link, or it leads to no review.",
  "unknown-server":
    "the link is not on a Spacedock Review service this computer knows. Only review.spacedock.md links, or " +
    "links on a server this computer is paired with, can be read.",
  "revoked-or-expired": "the link has been withdrawn or has expired, or reviews on it are closed.",
  "rate-limited": "Spacedock Review is refusing requests for now. Try again later.",
  service: "Spacedock Review answered with an error. Try again later.",
  "no-connection": "Spacedock Review could not be reached. Check the connection and try again.",
};

/**
 * Texts the plugin itself writes for the person posting a comment, shown in the panel as they are. A
 * ReviewError names one by its key, so no other text can be shown this way.
 */
export const NOTICES = {
  "write-first": "Write a comment first.",
  "needs-quote": "A comment needs a quote from the document.",
  "quote-too-long": QUOTE_TOO_LONG,
  "newer-version": "A newer version of this document arrived. Refresh and comment again.",
} as const;

export class ReviewError extends Error {
  constructor(
    /** For tests and this process only; never shown outside it. */
    message: string,
    readonly kind: ReviewErrorKind = "service",
    /** A link refusal Review Web would name, shown in the panel as Review Web shows it. */
    readonly refusal: LinkRefusal | null = null,
    /** A text the plugin wrote for the person, shown as it is. */
    readonly notice: keyof typeof NOTICES | null = null,
  ) {
    super(message);
  }
}

/** The kind of any failure: a ReviewError's own, a body that is not JSON a service error, anything else no connection. */
export function failureKind(error: unknown): FailureKind {
  if (error instanceof ReviewError) return error.kind;
  if (error instanceof SyntaxError) return "service";
  return "no-connection";
}

/**
 * The only text a failure shows outside this process: "<lead>: <the kind's reason>", or a link refusal or a
 * plugin notice the error names. Nothing a server sent and no error message is read.
 */
export function failureText(error: unknown, lead: string): string {
  if (error instanceof ReviewError) {
    if (error.refusal) return refusalMessage(error.refusal);
    if (error.notice) return NOTICES[error.notice];
  }
  return `${lead}: ${FAILURE_REASONS[failureKind(error)]}`;
}

/** How a failed comment begins in the panel. */
export const COMMENT_LEAD = "Could not send the comment";

/** What the panel and the read tool say when the publisher read stopped at an HTTP redirect. */
export const REDIRECT_REFUSED = "Review answered with an HTTP redirect, which the plugin does not follow.";

/** A Review request stopped at an HTTP redirect, which the plugin does not follow. */
class RedirectRefused extends ReviewError {}

/**
 * True when `url` is a share link the plugin may act on now: on review.spacedock.md, or on an origin with
 * an rr credential file now. Nothing saved by this plugin changes the answer.
 */
export async function countsNow(url: string): Promise<boolean> {
  return hasShareShape(url) && isShareUrl(url, await pairedOrigins());
}

/** The share link as given (fragment dropped); refused, before any request, unless it counts now. */
async function checkedLink(shareUrl: string): Promise<string> {
  const url = shareUrl.trim().replace(/#.*$/, "");
  if (!hasShareShape(url)) throw new ReviewError("That is not a Spacedock Review share link.", "bad-link");
  if (!(await countsNow(url))) throw new ReviewError(notReviewOriginMessage(url), "unknown-server");
  return url;
}

/** Where a review's Room requests go: its redirect target when it has one, else the link itself. */
function roomUrl(link: string, held: RoomSession | undefined): string {
  return held?.target ?? link;
}

// ---------------------------------------------------------------- Room (reviewer) side

/**
 * What a share address answers a Room request it took with: one shape for each Room action the service's
 * document gives (entering, reading, naming the reviewer, listing or sending feedback). Which one arrived is
 * told with `names`, by a field only that answer has.
 */
type RoomReply = NonNullable<ReplyBody<"POST", typeof PATHS.room, OkStatusOf<"POST", typeof PATHS.room>>>;

/**
 * A stored reviewer name at the top of the answer. The document does not give this shape: it names the stored
 * name as `reviewer.displayName`. It is written here, once, because the plugin still reads it when that one
 * is absent.
 */
interface UnlistedReviewerName {
  displayName?: string;
}

/**
 * Every request to a Review service goes through here, Home's briefings list included. An HTTP redirect (3xx) is refused with an error,
 * never followed, so a request and what it carries (a comment, the session cookie and CSRF token, the
 * device credential) reach only the address it was made for. The service's own redirect, in its `enter`
 * answer, is a JSON field and is handled in `enter`.
 */
export async function request(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...init, redirect: "manual" });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => undefined);
    throw new RedirectRefused(REDIRECT_REFUSED);
  }
  return response;
}

/**
 * Enters the Room of the review `shareUrl` names. Returns the link (the review's identity, as given) and
 * the origin its Room is at, which differs after a redirect.
 */
async function enter(shareUrl: string): Promise<{ answer: RoomReply; link: string; origin: string; session: RoomSession }> {
  const link = await checkedLink(shareUrl);
  const store = await loadSessions();
  const held = store.get(link);
  let url = roomUrl(link, held);
  for (let hop = 0; hop < 2; hop += 1) {
    const origin = new URL(url).origin;
    // The cookie goes only to the address it was issued for.
    const sent = held && url === roomUrl(link, held) ? held : undefined;
    const response = await request(url, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(sent ? { Cookie: sent.cookie } : {}),
      },
      body: JSON.stringify({ action: "enter" }),
    });
    if (!response.ok) {
      // The body is read only to name a refusal by its exact wording; none of it goes into the error.
      const refusal = linkRefusalIn(response.status, await response.text().catch(() => ""));
      if (refusal) throw new ReviewError(refusalMessage(refusal), refusalKind(refusal), refusal);
      if (response.status === 429) throw new ReviewError("Review refused a new session.", "rate-limited");
      throw new ReviewError(`Could not open the review (${response.status}).`);
    }
    const answer = await replyJson(response, "POST", PATHS.room);
    if (names(answer, "redirect") && hasText(answer.redirect)) {
      url = `${new URL(answer.redirect).origin}${new URL(link).pathname}`;
      continue;
    }
    const setCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("relay_room_session="));
    const cookie = setCookie ? setCookie.split(";")[0] : sent?.cookie;
    if (!cookie) throw new ReviewError("Review did not start a session.");
    // Stored under the link the person opened; a redirect target is only where its requests go.
    const csrf = names(answer, "csrfToken") ? answer.csrfToken : undefined;
    const session: RoomSession = { cookie, csrf: csrf!, ...(url === link ? {} : { target: url }) };
    store.set(link, session);
    await saveSessions();
    // The session this enter itself made, so what is read with it is tied to it even if another enter replaces it meanwhile.
    return { answer, link, origin, session };
  }
  throw new ReviewError("Review redirected more than once.");
}

/** The kind of a link refusal: a limit that passes, a link that leads to no review, or one closed for good. */
function refusalKind(refusal: LinkRefusal): ReviewErrorKind {
  if (!refusal.stop) return "rate-limited";
  if (refusal.label === "Link not found") return "bad-link";
  return "revoked-or-expired";
}

/** A JSON body's top-level `error` when it is a string, decoded; otherwise empty. Used only to tell a refusal apart. */
function topLevelError(raw: string): string {
  try {
    const body = JSON.parse(raw) as { error?: unknown } | null;
    return body !== null && typeof body === "object" && typeof body.error === "string" ? body.error : "";
  } catch {
    return "";
  }
}

async function roomAction(shareUrl: string, body: unknown): Promise<RoomReply> {
  const link = await checkedLink(shareUrl);
  const store = await loadSessions();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let held = store.get(link);
    if (!held) {
      await enter(link);
      held = store.get(link);
    }
    if (!held) throw new ReviewError("No Review session.");
    const url = roomUrl(link, held);
    const origin = new URL(url).origin;
    const response = await request(url, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: held.cookie,
        "X-Relay-Room-Csrf": held.csrf,
      },
      body: JSON.stringify(body),
    });
    if (response.ok) return replyJson(response, "POST", PATHS.room);
    // The body is read only to tell a refused CSRF token; none of it goes into the error.
    const text = await response.text().catch(() => "");
    // Re-enter only for a refused CSRF token, as the Room page does; a revoked session is not
    // silently replaced. Only the decoded top-level `error` string is read for it.
    if (attempt === 0 && /csrf/i.test(topLevelError(text))) {
      await enter(link);
      continue;
    }
    throw new ReviewError(`Review refused (${response.status}).`, response.status === 429 ? "rate-limited" : "service");
  }
  throw new ReviewError("Review refused the request.");
}

/**
 * Whether a comment's `earlierVersion` marks it as written on an earlier version. The service's document
 * types the field as the version number the comment was written on, present only for an earlier one, so any
 * positive number counts; a legacy `true` counts too. Anything else (absent, 0, a negative, NaN, a string)
 * does not. The parameter is the document's type, so a document that retypes the field fails `tsc` at the call.
 */
export function isEarlierVersion(earlierVersion: number | undefined): boolean {
  const value: unknown = earlierVersion;
  return value === true || (typeof value === "number" && Number.isFinite(value) && value > 0);
}

/** Whether a reply field the document types as a boolean is set. */
const isSet = (value: boolean | undefined): boolean => Boolean(value);

/** Whether a reply field the document types as a string holds text: the plain truth test, with the type checked. */
const hasText = (value: string | null | undefined): value is string => Boolean(value);

/** Whether a reply field the document types as an object is there: the plain truth test, with the type checked. */
const isThere = <T extends object>(value: T | null | undefined): value is T => Boolean(value);

/**
 * The name the service stored for the reviewer, from its answer to naming them. The document names it as
 * `reviewer.displayName`. A top-level `displayName`, which it does not name, is still read when that one is absent.
 * Throws when the answer is not an object.
 */
function storedName(set: RoomReply | UnlistedReviewerName): string | undefined {
  // `in` is here for what it does to an answer that is not an object (`false`, null, a number, a string): it
  // throws, so the comment stops before anything more is sent, with the error this has always given. It picks
  // no shape: `names` does that, and reads only a field a shape declares.
  const topLevel = "displayName" in set && names(set, "displayName") && typeof set.displayName === "string" ? set.displayName : undefined;
  const listed = names(set, "reviewer") ? set.reviewer?.displayName : undefined;
  return listed ?? topLevel;
}

/** A reply field the document types as a string, encoded for a path segment. */
const encoded = (value: string): string => encodeURIComponent(value);

function digestOf(value: string | undefined): string | null {
  return value && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : null;
}

function authorOf(by: string | undefined): { author: string; kind: ReviewComment["authorKind"] } {
  if (!by) return { author: "Unknown", kind: "unknown" };
  if (by.startsWith("agent:")) return { author: by.slice(6), kind: "agent" };
  if (by.startsWith("person:")) return { author: by.slice(7), kind: "person" };
  return { author: by, kind: "unknown" };
}

// ---------------------------------------------------------------- publisher side

interface DeviceCredential {
  deviceId: string;
  secret: string;
}

export async function deviceCredential(origin: string): Promise<DeviceCredential | null> {
  try {
    const raw = JSON.parse(
      await readFile(join(rrCredentialDir(), `${encodeURIComponent(origin)}.json`), "utf8"),
    ) as Partial<DeviceCredential>;
    if (typeof raw.deviceId === "string" && typeof raw.secret === "string") {
      return { deviceId: raw.deviceId, secret: raw.secret };
    }
  } catch {
    // No rr credential for this origin on this computer.
  }
  return null;
}

/**
 * A stored result.json. The service's document gives this reply as bytes, with no shape, so the fields the
 * plugin reads are listed here and checked by isStoredResult.
 */
interface StoredResult {
  annotations?: Array<{
    id?: string;
    by?: string;
    body?: string;
    selectors?: Array<{ type?: string; exact?: string }>;
  }>;
  resolution?: { decision?: string; reason?: string; by?: string; at?: string };
  actor?: string;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A result.json body of the expected shape: an object, with an array of annotation objects and a resolution
 * object if present.
 */
function isStoredResult(value: unknown): value is StoredResult {
  if (!isPlainObject(value)) return false;
  if (value.annotations !== undefined) {
    if (!Array.isArray(value.annotations) || !value.annotations.every(isPlainObject)) return false;
  }
  return value.resolution === undefined || value.resolution === null || isPlainObject(value.resolution);
}

/**
 * Every comment and the decision, read with this computer's rr device, or null if it may not. `complete` is
 * false when a listed result could not be read, so the comments and decision may be missing a part.
 */
async function publisherRead(
  origin: string,
  briefingId: string,
  credential: DeviceCredential | null,
): Promise<{ comments: ReviewComment[]; decision: ReviewSnapshot["decision"]; complete: boolean } | null> {
  if (!credential) return null;
  const headers = {
    Authorization: `Bearer ${credential.secret}`,
    "X-Subspace-Device": credential.deviceId,
  };
  // Relay takes the Briefing id with its colon as is; a percent-encoded colon is refused.
  if (!/^briefing:[A-Za-z0-9_-]+$/.test(briefingId)) return null;
  const list = await request(reviewUrl(origin, "GET", PATHS.briefingResults, { b: briefingId }), { headers });
  if (list.status === 401 || list.status === 403 || list.status === 404) return null;
  if (!list.ok) {
    await list.body?.cancel().catch(() => undefined);
    throw new ReviewError(`Could not list comments (${list.status}).`);
  }
  const { results } = await replyJson(list, "GET", PATHS.briefingResults);
  const comments: ReviewComment[] = [];
  let decision: ReviewSnapshot["decision"] = null;
  const settled = await Promise.allSettled(
    results!.map(async (summary) => {
      const response = await request(
        reviewUrl(origin, "GET", PATHS.briefingResultJson, { b: briefingId, r: encoded(summary.resultId!) }),
        { headers },
      );
      if (!response.ok) return null;
      return { summary, result: (await response.json()) as StoredResult };
    }),
  );
  // A refused redirect wins over any other failure, so the reader is told about it whatever failed first.
  const failures = settled.flatMap((entry) => (entry.status === "rejected" ? [entry.reason as unknown] : []));
  if (failures.length) throw failures.find((reason) => reason instanceof RedirectRefused) ?? failures[0];
  const bodies = settled.map((entry) => (entry.status === "fulfilled" ? entry.value : null));
  // A listed result that answered non-2xx is skipped, as before, but leaves the read incomplete; so does a
  // body that is not a result object.
  const complete = bodies.every((entry) => entry !== null && isStoredResult(entry.result));
  for (const entry of bodies) {
    // A rejected body adds no comment and no decision.
    if (!entry || !isStoredResult(entry.result)) continue;
    const { summary, result } = entry;
    for (const annotation of result.annotations ?? []) {
      const { author, kind } = authorOf(annotation.by);
      comments.push({
        id: annotation.id ?? null,
        author,
        authorKind: isSet(summary.owner) ? "owner" : kind,
        body: annotation.body ?? "",
        quote: annotation.selectors?.find((s) => s.type === "TextQuoteSelector")?.exact ?? null,
        receivedAt: summary.receivedAt!,
        earlierVersion: false,
        mine: false,
      });
    }
    // Only a Resolution whose envelope says owner is the owner's decision.
    if (result.resolution?.decision && isSet(summary.owner)) {
      decision = {
        decision: result.resolution.decision,
        reason: result.resolution.reason ?? null,
        by: result.resolution.by ? authorOf(result.resolution.by).author : null,
        at: result.resolution.at ?? summary.receivedAt!,
      };
    }
  }
  comments.sort((a, b) => (a.receivedAt ?? "").localeCompare(b.receivedAt ?? ""));
  return { comments, decision, complete };
}

// ---------------------------------------------------------------- operations

/** The owner's decision link: Review Web opens Finish for it, with nothing chosen. */
const DECIDE_FRAGMENT = "#decide";

const isPixels = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * The images a read carries, as the panel draws them: only a PNG or JPEG with a path, a size and
 * base64 bytes, and at most MAX_REVIEW_IMAGES. Anything else in the list is left out.
 */
export function imagesOf(list: unknown): ReviewImage[] {
  const out: ReviewImage[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (out.length === MAX_REVIEW_IMAGES) break;
    if (!entry || typeof entry !== "object") continue;
    const { uri, mediaType, width, height, bytes } = entry as Record<string, unknown>;
    if (typeof uri !== "string" || !uri) continue;
    if (mediaType !== "image/png" && mediaType !== "image/jpeg") continue;
    if (!isPixels(width) || !isPixels(height)) continue;
    if (typeof bytes !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(bytes)) continue;
    out.push({ uri, mediaType, width, height, bytes });
  }
  return out;
}

/**
 * Who a review's session and credentials make the reader right now: a digest of the device ids at the link's
 * origin and at its Room's origin and of the session cookie (never the secrets themselves), plus the device
 * credential for the Room's origin. `owner` is null with no session. A stored read belongs to the identity its
 * request started with, so a re-pairing or a replaced session in between leaves it to nobody else.
 */
export async function identityOf(
  link: string,
  entered?: RoomSession,
): Promise<{ owner: string | null; devices: string | null; room: DeviceCredential | null }> {
  const session = entered ?? (await loadSessions()).get(link);
  if (!session) return { owner: null, devices: null, room: null };
  const linkOrigin = new URL(link).origin;
  const roomOrigin = new URL(roomUrl(link, session)).origin;
  const linkDevice = await deviceCredential(linkOrigin);
  const room = roomOrigin === linkOrigin ? linkDevice : await deviceCredential(roomOrigin);
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return {
    owner: digest([linkDevice?.deviceId ?? null, room?.deviceId ?? null, session.cookie]),
    // The device part alone: a read that began under other devices than it ended under holds no publisher data.
    devices: digest([linkDevice?.deviceId ?? null, room?.deviceId ?? null]),
    room,
  };
}

export async function openReview(shareUrl: string): Promise<ReviewSnapshot> {
  return (await openReviewOwned(shareUrl)).snapshot;
}

/** `openReview`, with the identity (see identityOf) the read was made under, for the stored copy. */
export async function openReviewOwned(shareUrl: string): Promise<{ snapshot: ReviewSnapshot; owner: string | null }> {
  // When this read began: replies to overlapping reads are ordered by it, not by when each one finished.
  const startedAt = new Date().toISOString();
  const { answer, link, origin, session } = await enter(shareUrl);
  const { owner, devices, room } = await identityOf(link, session);
  // Only the answer to entering has `read`; from here on `answer` is that shape.
  if (!names(answer, "read") || !isThere(answer.read)) throw new ReviewError("Review answered without the document.");
  const read = answer.read;
  // Only a read that carries the document has `briefing` and its bytes.
  const briefing = (names(read, "briefing") ? read.briefing : undefined)!;
  const bytes = names(read, "artifactBytesBase64") ? read.artifactBytesBase64 : undefined;
  const document = Buffer.from(bytes ?? "", "base64").toString("utf8");
  const images = imagesOf(names(read, "images") ? read.images : undefined);
  const reviewerName =
    read.reviewer?.displayName ?? read.anonymousAlias ?? answer.anonymousAlias ?? "Guest";

  // A failed publisher read falls back to this session's comments. Only a refused HTTP redirect is told to
  // the reader; any other failure stays silent, as before.
  let publisherReadError: string | null = null;
  let failedParts = false;
  const listed = await publisherRead(origin, answer.briefingId!, room).catch((error: unknown) => {
    if (error instanceof RedirectRefused) publisherReadError = REDIRECT_REFUSED;
    failedParts = room !== null;
    return null;
  });
  // The devices changed (a pairing, an unpairing) while it was read: what the old device's publisher read
  // returned is not for whoever holds the credentials now, so it is left out and nothing of it is stored.
  const moved = listed !== null && (await identityOf(link, session)).devices !== devices;
  const publisher = moved ? null : listed;
  if (moved) failedParts = true;
  // This session's own comments come back on every enter; the publisher's listing can lag them.
  const own: ReviewComment[] = [];
  for (const submission of read.submissions ?? []) {
    for (const annotation of submission.annotations ?? []) {
      const { author, kind } = authorOf(annotation.by);
      own.push({
        id: annotation.id ?? null,
        author,
        authorKind: kind,
        body: annotation.body ?? "",
        quote: annotation.quote ?? annotation.anchor?.exact ?? null,
        receivedAt: submission.receivedAt ?? null,
        earlierVersion: isEarlierVersion(annotation.earlierVersion),
        mine: true,
      });
    }
  }
  // The enter read omits annotation ids, so match a listed comment to an own one by its content.
  const sameComment = (c: ReviewComment) => `${c.author}\u0000${c.quote ?? ""}\u0000${c.body}`;
  const ownKeys = new Set(own.map(sameComment));
  let comments: ReviewComment[];
  if (publisher) {
    const listedKeys = new Set(publisher.comments.map(sameComment));
    comments = [
      ...publisher.comments.map((c) => ({ ...c, mine: ownKeys.has(sameComment(c)) })),
      ...own.filter((c) => !listedKeys.has(sameComment(c))),
    ];
    comments.sort((a, b) => (a.receivedAt ?? "").localeCompare(b.receivedAt ?? ""));
  } else {
    comments = own;
    if (isSet(read.feedbackSharing?.peersAvailable)) {
      try {
        const peers = await roomAction(link, { action: "reviewer-feedback", after: null });
        for (const peer of (names(peers, "feedback") ? peers.feedback : undefined) ?? []) {
          if (isSet(peer.mine)) continue;
          const { author, kind } = authorOf(peer.by);
          comments.push({
            id: peer.id ?? null,
            author,
            authorKind: kind,
            body: peer.body ?? "",
            quote: peer.quote ?? null,
            receivedAt: peer.receivedAt ?? null,
            // Of the two feedback answers the document lists, only one types the marker; read it on either.
            earlierVersion: isEarlierVersion((peer as { earlierVersion?: number }).earlierVersion),
            mine: false,
          });
        }
      } catch {
        // Peer comments are optional; keep the reader's own.
        failedParts = true;
      }
    }
  }

  const snapshot: ReviewSnapshot = {
    shareUrl: link,
    briefingId: answer.briefingId!,
    version: read.version!,
    question: read.question ?? null,
    publishedAt: read.publishedAt ?? null,
    artifactSha256: digestOf(briefing.artifactSha256),
    documentName: briefing.uri!,
    mediaType: briefing.artifactMediaType!,
    document,
    ...(images.length > 0 ? { images } : {}),
    reviewerName,
    publisherAccess: publisher !== null,
    commentSource: publisher ? "publisher" : "session",
    publisherReadError,
    publisherIncomplete: publisher !== null && !publisher.complete,
    // Only a complete publisher read is sure this computer owns the review; any uncertain part hides the button.
    decideUrl: publisher?.complete && new URL(link).origin === origin ? `${link}${DECIDE_FRAGMENT}` : null,
    comments,
    decision:
      publisher?.decision ??
      (isThere(answer.decided) ? { decision: answer.decided.decision!, reason: null, by: null, at: null } : null),
    fetchedAt: startedAt,
    ...(failedParts || (publisher !== null && !publisher.complete) ? { partial: true } : {}),
  };
  return { snapshot, owner: moved ? null : owner };
}

export async function postComment(input: {
  shareUrl: string;
  briefingId: string;
  quote: string;
  body: string;
  name: string;
}): Promise<{ resultId: string; as: string }> {
  const body = input.body.trim();
  // The quote goes exactly as the panel gives it: a diagram or code body keeps its whitespace.
  const quote = input.quote;
  if (!body) throw new ReviewError(NOTICES["write-first"], "service", null, "write-first");
  if (isBlankQuote(quote)) throw new ReviewError(NOTICES["needs-quote"], "service", null, "needs-quote");
  // Review refuses a longer quote; cutting it would quote something the person did not choose.
  if (quote.length > MAX_QUOTE_LENGTH) throw new ReviewError(QUOTE_TOO_LONG, "service", null, "quote-too-long");

  const { answer, link } = await enter(input.shareUrl);
  // Only the answer to entering has `read`; from here on `answer` is that shape.
  if (!names(answer, "read") || !isThere(answer.read)) throw new ReviewError("Review answered without the document.");
  const read = answer.read;
  // Only a read that carries the document has `briefing`.
  const briefing = (names(read, "briefing") ? read.briefing : undefined)!;
  if (answer.briefingId !== input.briefingId) {
    throw new ReviewError(NOTICES["newer-version"], "service", null, "newer-version");
  }
  let label = read.reviewer?.displayName ?? read.anonymousAlias ?? answer.anonymousAlias ?? "";
  const wanted = input.name.trim();
  if (wanted && wanted !== label) {
    const set = await roomAction(link, {
      action: "reviewer",
      name: wanted,
    });
    label = storedName(set) ?? wanted;
  }
  if (!label) throw new ReviewError("Review gave this session no name.");

  const by = `person:${label}`;
  const annotation = {
    type: "Annotation",
    id: `annotation:${randomBytes(16).toString("hex")}`,
    briefing: answer.briefingId,
    by,
    at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    target: briefing.artifactId,
    kind: "comment",
    body,
    selectors: [{ type: "TextQuoteSelector", exact: quote }],
  };
  const result = {
    type: "review-v1-result",
    mode: "feedback",
    briefing: answer.briefingId,
    artifact: {
      id: briefing.artifactId,
      uri: briefing.uri,
      mediaType: briefing.artifactMediaType,
      rev: briefing.rev,
    },
    annotations: [annotation],
    actor: by,
  };
  const accepted = await roomAction(link, {
    review: `${JSON.stringify(annotation)}\n`,
    result: JSON.stringify(result),
  });
  const resultId = names(accepted, "resultId") ? accepted.resultId : undefined;
  return { resultId: resultId!, as: label };
}
