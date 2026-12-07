// Talks to a Spacedock Review (Relay) deployment as a Room reviewer, and as the publisher when this
// computer's rr device published the Briefing. Every credential stays in this file's process: the
// Room session cookie and CSRF token, and the device secret. None of them is logged, returned to
// the client, or put in an error message.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ReviewComment, ReviewSnapshot } from "../shared/review";
import { hasShareShape, isShareUrl, linkRefusalIn, notReviewOriginMessage, refusalMessage } from "../shared/review";

interface RoomSession {
  cookie: string;
  csrf: string;
  /**
   * For a review the service redirected to: the share link the person opened, on review.spacedock.md or a
   * paired origin. The redirected review may be used only while that link's origin still counts.
   */
  from?: string;
}

// Paths are computed per call so XDG_STATE_HOME is read when they are used, not at import.
function stateHome(): string {
  return process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state");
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
    const raw = JSON.parse(await readFile(sessionsFile(), "utf8")) as Record<string, RoomSession>;
    sessions = new Map(Object.entries(raw));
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

export class ReviewError extends Error {}

/**
 * The allowed share link a request for `url` rests on, or null when it may not be made. That is `url`
 * itself when its origin counts now (review.spacedock.md, or an origin with an rr credential now).
 * A review the service redirected to rests on the link the person opened: it counts only when its saved
 * session names that link, the link has the same share id, and the link's origin still counts. A saved
 * session alone counts for nothing.
 */
async function allowedLinkFor(url: string): Promise<string | null> {
  if (!hasShareShape(url)) return null;
  const paired = await pairedOrigins();
  if (isShareUrl(url, paired)) return url;
  const from = (await loadSessions()).get(url)?.from;
  if (typeof from !== "string" || !isShareUrl(from, paired)) return null;
  return new URL(from).pathname === new URL(url).pathname ? from : null;
}

/** True when the plugin may send requests for `url`; see allowedLinkFor. */
export async function mayRequest(url: string): Promise<boolean> {
  return (await allowedLinkFor(url)) !== null;
}

/** The share link's origin and address, and the allowed link it rests on; refused before any request. */
async function shareParts(shareUrl: string): Promise<{ origin: string; url: string; from: string }> {
  const url = shareUrl.trim().replace(/#.*$/, "");
  if (!hasShareShape(url)) throw new ReviewError("That is not a Spacedock Review share link.");
  const from = await allowedLinkFor(url);
  if (!from) throw new ReviewError(notReviewOriginMessage(url));
  return { origin: new URL(url).origin, url, from };
}

/** `text` with every credential in `secrets` replaced, for text that may go into an error message. */
export function redact(text: string, secrets: ReadonlyArray<string | undefined>): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

/**
 * A short reason for a refused request. A server or proxy can echo the request back, so every
 * credential the request carried is passed as `secrets` and removed before the text is used.
 */
export async function errorText(response: Response, secrets: ReadonlyArray<string | undefined> = []): Promise<string> {
  const text = redact(await response.text().catch(() => ""), secrets);
  try {
    const body = JSON.parse(text) as { error?: unknown; code?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // Not JSON; fall through.
  }
  return text.slice(0, 200) || redact(response.statusText, secrets);
}

/** The credentials a Room request carries: the cookie, its value alone, and the CSRF token. */
function sessionSecrets(session: Partial<RoomSession> | undefined): string[] {
  if (!session) return [];
  const value = session.cookie?.slice(session.cookie.indexOf("=") + 1);
  return [session.cookie, value, session.csrf].filter((s): s is string => Boolean(s));
}

// ---------------------------------------------------------------- Room (reviewer) side

interface EnterAnswer {
  csrfToken: string;
  briefingId: string;
  anonymousAlias?: string;
  owner?: boolean;
  decided?: { decision: string } | null;
  read?: RoomRead;
  redirect?: string;
}

interface RoomRead {
  briefingId: string;
  version: number;
  publishedAt?: string;
  question?: string | null;
  reviewer?: { displayName?: string } | null;
  anonymousAlias?: string;
  briefing: {
    artifactId: string;
    uri: string;
    artifactMediaType: string;
    artifactSha256?: string;
    rev: string;
  };
  artifactBytesBase64?: string;
  submissions?: Array<{
    receivedAt?: string;
    annotations?: Array<{
      id?: string;
      by?: string;
      body?: string;
      quote?: string;
      earlierVersion?: boolean;
      anchor?: { exact?: string };
    }>;
  }>;
  feedbackSharing?: { peersAvailable?: boolean };
}

async function enter(shareUrl: string): Promise<{ answer: EnterAnswer; url: string; origin: string }> {
  const parts = await shareParts(shareUrl);
  let { origin, url } = parts;
  const store = await loadSessions();
  for (let hop = 0; hop < 2; hop += 1) {
    const held = store.get(url);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(held ? { Cookie: held.cookie } : {}),
      },
      body: JSON.stringify({ action: "enter" }),
    });
    if (!response.ok) {
      const refusal = linkRefusalIn(response.status, await response.clone().text().catch(() => ""));
      if (refusal) throw new ReviewError(refusalMessage(refusal));
    }
    if (response.status === 429) {
      const wait = response.headers.get("retry-after");
      throw new ReviewError(
        `Review refused a new session: ${await errorText(response, sessionSecrets(held))}${wait ? ` (retry in ${wait}s)` : ""}`,
      );
    }
    if (!response.ok) {
      throw new ReviewError(`Could not open the review: ${await errorText(response, sessionSecrets(held))}`);
    }
    const answer = (await response.json()) as EnterAnswer;
    if (answer.redirect) {
      origin = new URL(answer.redirect).origin;
      url = `${origin}${new URL(url).pathname}`;
      continue;
    }
    const setCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("relay_room_session="));
    const cookie = setCookie ? setCookie.split(";")[0] : held?.cookie;
    if (!cookie) throw new ReviewError("Review did not start a session.");
    // A redirected review keeps the allowed link it was reached from.
    store.set(url, { cookie, csrf: answer.csrfToken, ...(url === parts.from ? {} : { from: parts.from }) });
    await saveSessions();
    return { answer, url, origin };
  }
  throw new ReviewError("Review redirected more than once.");
}

async function roomAction<T>(shareUrl: string, body: unknown): Promise<T> {
  const { origin, url } = await shareParts(shareUrl);
  const store = await loadSessions();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let held = store.get(url);
    if (!held) {
      await enter(url);
      held = store.get(url);
    }
    if (!held) throw new ReviewError("No Review session.");
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: held.cookie,
        "X-Relay-Room-Csrf": held.csrf,
      },
      body: JSON.stringify(body),
    });
    if (response.ok) return (await response.json()) as T;
    const text = await errorText(response, sessionSecrets(held));
    // Re-enter only for a refused CSRF token, as the Room page does; a revoked session is not
    // silently replaced.
    if (attempt === 0 && /csrf/i.test(text)) {
      await enter(url);
      continue;
    }
    throw new ReviewError(`Review refused (${response.status}): ${text}`);
  }
  throw new ReviewError("Review refused the request.");
}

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

interface ResultSummary {
  resultId: string;
  owner?: boolean;
  kind?: string;
  name?: string;
  receivedAt: string;
}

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

/** Every comment and the decision, read with this computer's rr device, or null if it may not. */
async function publisherRead(
  origin: string,
  briefingId: string,
): Promise<{ comments: ReviewComment[]; decision: ReviewSnapshot["decision"] } | null> {
  const credential = await deviceCredential(origin);
  if (!credential) return null;
  const headers = {
    Authorization: `Bearer ${credential.secret}`,
    "X-Subspace-Device": credential.deviceId,
  };
  // Relay takes the Briefing id with its colon as is; a percent-encoded colon is refused.
  if (!/^briefing:[A-Za-z0-9_-]+$/.test(briefingId)) return null;
  const base = `${origin}/api/briefing/${briefingId}`;
  const list = await fetch(`${base}/results`, { headers });
  if (list.status === 401 || list.status === 403 || list.status === 404) return null;
  if (!list.ok) throw new ReviewError(`Could not list comments: ${await errorText(list, [credential.secret])}`);
  const { results } = (await list.json()) as { results: ResultSummary[] };
  const comments: ReviewComment[] = [];
  let decision: ReviewSnapshot["decision"] = null;
  const bodies = await Promise.all(
    results.map(async (summary) => {
      const response = await fetch(
        `${base}/result/${encodeURIComponent(summary.resultId)}/result.json`,
        { headers },
      );
      if (!response.ok) return null;
      return { summary, result: (await response.json()) as StoredResult };
    }),
  );
  for (const entry of bodies) {
    if (!entry) continue;
    const { summary, result } = entry;
    for (const annotation of result.annotations ?? []) {
      const { author, kind } = authorOf(annotation.by);
      comments.push({
        id: annotation.id ?? null,
        author,
        authorKind: summary.owner ? "owner" : kind,
        body: annotation.body ?? "",
        quote: annotation.selectors?.find((s) => s.type === "TextQuoteSelector")?.exact ?? null,
        receivedAt: summary.receivedAt,
        earlierVersion: false,
        mine: false,
      });
    }
    // Only a Resolution whose envelope says owner is the owner's decision.
    if (result.resolution?.decision && summary.owner) {
      decision = {
        decision: result.resolution.decision,
        reason: result.resolution.reason ?? null,
        by: result.resolution.by ? authorOf(result.resolution.by).author : null,
        at: result.resolution.at ?? summary.receivedAt,
      };
    }
  }
  comments.sort((a, b) => (a.receivedAt ?? "").localeCompare(b.receivedAt ?? ""));
  return { comments, decision };
}

// ---------------------------------------------------------------- operations

export async function openReview(shareUrl: string): Promise<ReviewSnapshot> {
  const { answer, url, origin } = await enter(shareUrl);
  const read = answer.read;
  if (!read) throw new ReviewError("Review answered without the document.");
  const document = Buffer.from(read.artifactBytesBase64 ?? "", "base64").toString("utf8");
  const reviewerName =
    read.reviewer?.displayName ?? read.anonymousAlias ?? answer.anonymousAlias ?? "Guest";

  const publisher = await publisherRead(origin, answer.briefingId).catch(() => null);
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
        earlierVersion: annotation.earlierVersion === true,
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
    if (read.feedbackSharing?.peersAvailable) {
      try {
        const peers = await roomAction<{
          feedback?: Array<{
            id?: string;
            receivedAt?: string;
            by?: string;
            body?: string;
            quote?: string;
            mine?: boolean;
          }>;
        }>(url, { action: "reviewer-feedback", after: null });
        for (const peer of peers.feedback ?? []) {
          if (peer.mine) continue;
          const { author, kind } = authorOf(peer.by);
          comments.push({
            id: peer.id ?? null,
            author,
            authorKind: kind,
            body: peer.body ?? "",
            quote: peer.quote ?? null,
            receivedAt: peer.receivedAt ?? null,
            earlierVersion: false,
            mine: false,
          });
        }
      } catch {
        // Peer comments are optional; keep the reader's own.
      }
    }
  }

  return {
    shareUrl: url,
    briefingId: answer.briefingId,
    version: read.version,
    question: read.question ?? null,
    publishedAt: read.publishedAt ?? null,
    artifactSha256: digestOf(read.briefing.artifactSha256),
    documentName: read.briefing.uri,
    mediaType: read.briefing.artifactMediaType,
    document,
    reviewerName,
    publisherAccess: publisher !== null,
    commentSource: publisher ? "publisher" : "session",
    comments,
    decision:
      publisher?.decision ??
      (answer.decided ? { decision: answer.decided.decision, reason: null, by: null, at: null } : null),
    fetchedAt: new Date().toISOString(),
  };
}

export async function postComment(input: {
  shareUrl: string;
  briefingId: string;
  quote: string;
  body: string;
  name: string;
}): Promise<{ resultId: string; as: string }> {
  const body = input.body.trim();
  const quote = input.quote.trim();
  if (!body) throw new ReviewError("Write a comment first.");
  if (!quote) throw new ReviewError("A comment needs a quote from the document.");

  const { answer, url } = await enter(input.shareUrl);
  const read = answer.read;
  if (!read) throw new ReviewError("Review answered without the document.");
  if (answer.briefingId !== input.briefingId) {
    throw new ReviewError("A newer version of this document arrived. Refresh and comment again.");
  }
  let label = read.reviewer?.displayName ?? read.anonymousAlias ?? answer.anonymousAlias ?? "";
  const wanted = input.name.trim();
  if (wanted && wanted !== label) {
    const set = await roomAction<{ reviewer?: { displayName?: string }; displayName?: string }>(url, {
      action: "reviewer",
      name: wanted,
    });
    label = set.reviewer?.displayName ?? set.displayName ?? wanted;
  }
  if (!label) throw new ReviewError("Review gave this session no name.");

  const by = `person:${label}`;
  const annotation = {
    type: "Annotation",
    id: `annotation:${randomBytes(16).toString("hex")}`,
    briefing: answer.briefingId,
    by,
    at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    target: read.briefing.artifactId,
    kind: "comment",
    body,
    selectors: [{ type: "TextQuoteSelector", exact: quote }],
  };
  const result = {
    type: "review-v1-result",
    mode: "feedback",
    briefing: answer.briefingId,
    artifact: {
      id: read.briefing.artifactId,
      uri: read.briefing.uri,
      mediaType: read.briefing.artifactMediaType,
      rev: read.briefing.rev,
    },
    annotations: [annotation],
    actor: by,
  };
  const accepted = await roomAction<{ resultId: string }>(url, {
    review: `${JSON.stringify(annotation)}\n`,
    result: JSON.stringify(result),
  });
  return { resultId: accepted.resultId, as: label };
}
