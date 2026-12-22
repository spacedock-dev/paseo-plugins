// Publishes a Markdown file to Spacedock Review over the service's own API (/publish.md, /revise.md), with
// this computer's device credential, and only once that credential is bound to the person's account: an
// anonymous publish would not show on their Home. The same file sent again revises its live link (same
// share link, next version); only implicit sends replace a revoked or expired link. Each request is saved (exact bytes
// and Idempotency-Key) before it is sent, and a retry sends only those same bytes.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { REVIEW_ORIGIN } from "../shared/review";
import { CredentialError, credentialPath, type DeviceCredential, loadCredential } from "./credential";
import { acquireLockWait, LockBusy, privateDir } from "./lock";
import { ReviewError, stateDir, stateHome } from "./relay";
import { ApiError, apiCall, errorCode, errorSentence, isCount, isShape, isText, readBinding, type Refused, type Reply, type TakenBody } from "./review-api";
import { isObject, parseStrict } from "./strict-json";
import { names, PATHS, type ReplyBody, SHARE_PREFIX } from "../shared/review-paths";

/** `text` with every credential in `secrets` replaced, for an upload refusal's reason. */
function redact(text: string, secrets: ReadonlyArray<string | undefined>): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

/** The package limit: Briefing plus artifact bytes. */
export const MAX_PACKAGE_BYTES = 1024 * 1024;
const ARTIFACT_ID = "artifact:plan";

/** Waits between tries of an unanswered send; tests shorten it. */
export const PUBLISH_TIMING = {
  retryMs: 2_000,
  tries: 3,
  timeoutMs: 30_000,
  /** The longest Retry-After waited out within one call; a longer one stops with the request kept. */
  maxInlineWaitMs: 10_000,
  /** How long a call waits for another Paseo publishing the same file. */
  lockWaitMs: 120_000,
};

export interface PublishResult {
  shareUrl: string;
  briefingId: string;
  version: number;
  /** True when this sent a new version of the file's live link. */
  revised: boolean;
}

/** What the plugin remembers about a file it published: the live link it revises. */
export interface PublishRecord {
  origin: string;
  path: string;
  shareUrl: string;
  roomId: string;
  briefingId: string;
  version: number;
  question: string;
  documentName: string;
  publishedAt: string;
  expiresAt: string | null;
}

/** A request saved before it is sent. `body` is in `<id>.bin` beside it. */
interface Transaction {
  id: string;
  kind: "publish" | "revise";
  origin: string;
  path: string;
  artifactSha256: string;
  question: string;
  documentName: string;
  briefingId: string;
  manifest: unknown;
  key: string;
  contentType: string;
  /** The device that first sent it: it is never resent under another credential. */
  deviceId: string;
  /** Binds new saved requests to the original credential, target, key and packet. */
  proof?: string;
  /** Only an intentional first send can be retried by the agent's create operation. */
  explicitCreate?: true;
  roomId?: string;
  base?: { briefingId: string; version: number; shareUrl: string };
  /** From a Retry-After, saved before waiting: the request is not sent again before this time (ms since 1970). */
  notBefore?: number;
}

const recordsFile = () => join(stateDir(), "publishes.json");
const txnDir = () => join(stateDir(), "publishing");

/** Writes `file` atomically (a new temp file, then rename) inside a checked private folder of the plugin. */
async function writePrivate(file: string, data: string | Buffer): Promise<void> {
  await privateDir(stateDir(), dirname(file));
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, data, { mode: 0o600, flag: "wx" });
  await rename(tmp, file);
}

/** Runs `work` holding the records store's lock, across processes, so no concurrent save loses a record. */
async function withStore<T>(work: () => Promise<T>): Promise<T> {
  const release = await acquireLockWait(await privateDir(stateDir()), "publishes", 10_000);
  try {
    return await work();
  } finally {
    await release();
  }
}

const isPublishRecord = (r: unknown): r is PublishRecord =>
  isObject(r) && typeof r.shareUrl === "string" && typeof r.path === "string" && typeof r.roomId === "string";

/**
 * The publish records for a change: none only when the file does not exist yet. Any other failure to read or
 * parse them throws, so a damaged store is reported and never overwritten.
 */
async function readRecordsForChange(): Promise<PublishRecord[]> {
  let text: string;
  try {
    text = await readFile(recordsFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ReviewError(`This computer's publish records (${recordsFile()}) cannot be read, so nothing was changed.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw) || !raw.every(isPublishRecord)) {
    throw new ReviewError(
      `This computer's publish records (${recordsFile()}) are damaged, so nothing was changed. Move the file aside to start a new list.`,
    );
  }
  return raw;
}

/** The plugin's own publish records, newest first, for showing. Unreadable records show as none. */
export async function readPublishRecords(): Promise<PublishRecord[]> {
  return readRecordsForChange().catch(() => []);
}

async function saveRecord(record: PublishRecord, expected?: PublishRecord | null): Promise<void> {
  await withStore(async () => {
    const records = await readRecordsForChange();
    const matches = (r: PublishRecord) => r.origin === record.origin && r.path === record.path;
    // null requires an unused path. Only the manual flow (undefined) can replace a mapping.
    if (expected !== undefined && !sameJson(records.filter(matches), expected ? [expected] : [])) {
      throw new ReviewError("The local record changed during delivery. The request was kept. Check the original review before retrying.");
    }
    const others = records.filter((r) => !matches(r));
    await writePrivate(recordsFile(), JSON.stringify([record, ...others].slice(0, 500)));
  });
}

async function dropRecord(origin: string, path: string): Promise<void> {
  await withStore(async () => {
    const all = await readRecordsForChange();
    const kept = all.filter((r) => !(r.origin === origin && r.path === path));
    if (kept.length !== all.length) await writePrivate(recordsFile(), JSON.stringify(kept));
  });
}

const RECOVER = " To settle a saved request manually, /review <file.md> may also publish the current edits. Only use it with the user's approval.";
const PENDING = "An earlier upload is unconfirmed. Its saved request was kept. Check the original file, question, link and device before retrying." + RECOVER;

async function pendingFor(origin: string, path: string, strict = false): Promise<Transaction | null> {
  let names: string[];
  try {
    names = (await readdir(txnDir())).filter((n) => n.endsWith(".json"));
  } catch {
    if (strict) throw new ReviewError(PENDING);
    return null;
  }
  let match: Transaction | null = null;
  for (const name of names) {
    try {
      const raw = await readFile(join(txnDir(), name), "utf8");
      const txn = (strict ? parseStrict(raw) : JSON.parse(raw)) as Transaction;
      if (typeof txn.origin !== "string" || typeof txn.path !== "string") throw new ReviewError(PENDING);
      if (txn.path !== path) continue;
      if (txn.origin !== origin) {
        if (strict) throw new ReviewError(PENDING);
        continue;
      }
      if (!strict) return txn;
      if (match || !/^[a-f0-9]{24}$/.test(txn.id) || name !== `${txn.id}.json`) throw new ReviewError(PENDING);
      match = txn;
    } catch (error) {
      // Another file's transaction can disappear between readdir and readFile.
      if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw new ReviewError(PENDING);
    }
  }
  return match;
}

async function dropTxn(txn: Transaction): Promise<void> {
  await unlink(join(txnDir(), `${txn.id}.json`)).catch(() => {});
  await unlink(join(txnDir(), `${txn.id}.bin`)).catch(() => {});
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** The file's name as a package path the service accepts, else `plan.md`. */
function documentNameOf(path: string): string {
  const name = basename(path);
  return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(name) && /\.(md|markdown)$/i.test(name) ? name : "plan.md";
}

/** The question reviewers see: the one given, else the document's first heading, else its name. */
function questionOf(given: string | undefined, text: string, name: string): string {
  const trimmed = given?.trim();
  if (trimmed) return trimmed.slice(0, 500);
  const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1]?.trim();
  return (heading || `Review ${name}`).slice(0, 500);
}

/** A multipart body built here, so a retry can send exactly the same bytes. */
function multipart(boundary: string, parts: Array<{ name: string; filename?: string; type?: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition = `form-data; name="${part.name}"${part.filename ? `; filename="${part.filename}"` : ""}`;
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n${part.type ? `Content-Type: ${part.type}\r\n` : ""}\r\n`),
      part.data,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

/** JSON values equal regardless of member order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameJson(a[k], b[k]));
  }
  return a === b;
}

const notPaired = (origin: string) =>
  `This computer is not paired with ${new URL(origin).host}, so it cannot publish. ` +
  "Pair it first: Pair this computer on the Review tab's Home, or ask the agent to show the pairing card. " +
  "Publishing without pairing would not show the review on your Home.";

/** Folders whose files are private: never published, wherever they are. `.worktrees` and the like are fine. */
const PRIVATE_PARTS = new Set([".git", ".review", ".ssh", ".gnupg", ".aws", ".kube", ".docker", ".password-store"]);
const PRIVATE_NAME = /credential|secret|token|password/i;

/**
 * Checks the path and reads the file. Refuses symbolic links, dot-named files, private folders, and anything
 * in the state root (XDG_STATE_HOME or ~/.local/state, where credentials and the plugin's records are). The
 * file is opened without following a link (O_NOFOLLOW), checked on that descriptor (a regular file that is
 * not the device credential under another name) and read from it.
 */
async function readSource(path: string, origin: string): Promise<{ real: string; bytes: Buffer }> {
  if (!isAbsolute(path)) throw new ReviewError("Give the file as an absolute path.");
  if (!/\.(md|markdown)$/i.test(path)) throw new ReviewError("Only Markdown files can be published.");
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new ReviewError(`No such file: ${path}`);
  }
  if (info.isSymbolicLink()) throw new ReviewError("A symbolic link is not published; give the file itself.");
  if (!info.isFile()) throw new ReviewError(`Not a file: ${path}`);
  const refuse = () => new ReviewError("That file is in a private or hidden place and is not published.");
  const real = await realpath(path);
  const parts = real.split(sep);
  if (basename(real).startsWith(".") || parts.some((part) => PRIVATE_PARTS.has(part))) throw refuse();
  const config = parts.indexOf(".config");
  if (config >= 0 && parts.slice(config + 1).some((part) => PRIVATE_NAME.test(part))) throw refuse();
  const root = await realpath(stateHome()).catch(() => stateHome());
  if (real === root || real.startsWith(root + sep)) throw refuse();

  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new ReviewError(`Cannot open ${path}.`);
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw new ReviewError(`Not a file: ${path}`);
    // A file with other hard links may be another name for a private file anywhere (any origin's credential).
    if (opened.nlink > 1) throw new ReviewError(`${path} has other hard links, so it is not published. Publish a copy.`);
    // The device credential reached by another name (a hard link) is never published.
    const credential = await stat(credentialPath(origin)).catch(() => null);
    if (credential && credential.dev === opened.dev && credential.ino === opened.ino) throw refuse();
    if (opened.size > MAX_PACKAGE_BYTES - 4096) throw new ReviewError("The file is too large to publish (the limit is 1 MiB).");
    const bytes = await handle.readFile();
    if (bytes.length > MAX_PACKAGE_BYTES - 4096) throw new ReviewError("The file is too large to publish (the limit is 1 MiB).");
    return { real, bytes };
  } finally {
    await handle.close();
  }
}

/** Reproduce even a pre-upgrade packet for comparison. Only the saved bytes are sent. */
function packet(bytes: Buffer, documentName: string, question: string, briefingId: string, boundary: string, base?: PublishRecord) {
  const artifactSha256 = sha256(bytes);
  const briefing = Buffer.from(
    JSON.stringify({
      type: "Briefing",
      version: "1",
      id: briefingId,
      question,
      artifacts: [{ id: ARTIFACT_ID, uri: documentName, mediaType: "text/markdown", rev: `sha256:${artifactSha256}` }],
      context: [],
    }),
  );
  const manifest = {
    type: "subspace-relay-package",
    version: "1",
    briefingSha256: `sha256:${sha256(briefing)}`,
    files: [{ artifactId: ARTIFACT_ID, uri: documentName, mediaType: "text/markdown", rev: `sha256:${artifactSha256}`, size: bytes.length }],
  };
  const body = multipart(boundary, [
    ...(base ? [{ name: "baseBriefingId", data: Buffer.from(base.briefingId) }] : []),
    { name: "manifest", filename: "manifest.json", type: "application/json", data: Buffer.from(JSON.stringify(manifest)) },
    { name: "briefing", filename: "briefing.json", type: "application/json", data: briefing },
    { name: ARTIFACT_ID, filename: documentName, type: "text/markdown", data: bytes },
  ]);
  return { body, manifest, artifactSha256 };
}

function proof(txn: Transaction, credential: DeviceCredential, body: Buffer): string {
  const { origin, path, kind, roomId, base, deviceId, key, contentType } = txn;
  return createHmac("sha256", credential.secret)
    .update(txn.explicitCreate ? "create" : "")
    .update(JSON.stringify([origin, path, kind, roomId, base, deviceId, key, contentType]))
    .update(body).digest("hex");
}

/** Builds and saves a new request for `bytes`; nothing is sent here. */
async function prepare(
  kind: Transaction["kind"],
  origin: string,
  path: string,
  bytes: Buffer,
  question: string,
  credential: DeviceCredential,
  base?: PublishRecord | null,
): Promise<Transaction> {
  const documentName = documentNameOf(path);
  const briefingId = `briefing:${randomBytes(16).toString("hex")}`;
  const boundary = `spacedock-review-${randomBytes(12).toString("hex")}`;
  const { body, manifest, artifactSha256 } = packet(bytes, documentName, question, briefingId, boundary, base ?? undefined);
  const txn: Transaction = {
    id: randomBytes(12).toString("hex"),
    kind,
    origin,
    path,
    artifactSha256,
    question,
    documentName,
    briefingId,
    manifest,
    key: `pub_${randomBytes(32).toString("hex")}`,
    contentType: `multipart/form-data; boundary=${boundary}`,
    deviceId: credential.deviceId,
    ...(base === null ? { explicitCreate: true as const } : {}),
    ...(base
      ? { roomId: base.roomId, base: { briefingId: base.briefingId, version: base.version, shareUrl: base.shareUrl } }
      : {}),
  };
  txn.proof = proof(txn, credential, body);
  // The exact bytes and key are on disk before the first send.
  await writePrivate(join(txnDir(), `${txn.id}.bin`), body);
  await writePrivate(join(txnDir(), `${txn.id}.json`), JSON.stringify(txn));
  return txn;
}

/** A publish the service took: its body is what the document gives a 200 or a 201, and no other status. */
interface PublishTaken {
  body: TakenBody<"POST", typeof PATHS.briefing> | null;
}
/** A revise the service took, likewise. */
interface ReviseTaken {
  body: TakenBody<"POST", typeof PATHS.roomBriefing> | null;
}
type ReviseReply = Reply<"POST", typeof PATHS.roomBriefing>;
type Acceptance = NonNullable<ReplyBody<"GET", typeof PATHS.briefingAcceptance, 200>>;

/** What one send carries: the saved bytes, their Content-Type and the saved key. */
interface SendInit {
  credential: DeviceCredential;
  headers: Record<string, string>;
  body: Uint8Array;
  timeoutMs: number;
}

/**
 * Sends the saved request with `call` (the publish or the revise operation), retrying an unanswered or busy
 * send with the same bytes and key only. The reply keeps the type of the operation that was called.
 */
async function send<R extends { status: number; retryAfter: number | null }>(
  txn: Transaction,
  credential: DeviceCredential,
  call: (init: SendInit) => Promise<R>,
  check?: BeforeSend,
): Promise<R | null> {
  const body = await readFile(join(txnDir(), `${txn.id}.bin`)).catch(() => {
    throw new ReviewError("Cannot read the saved upload. Its record was kept. Check the original review before retrying.");
  });
  for (let attempt = 1; ; attempt += 1) {
    // The service's wait holds across calls and restarts: nothing is sent before it ends.
    const left = (txn.notBefore ?? 0) - Date.now();
    if (left > PUBLISH_TIMING.maxInlineWaitMs) throw new ReviewError(askedToWait(left));
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    try {
      await check?.(txn, body);
    } catch (error) {
      // A previous attempt might already have reached the service.
      if (attempt > 1) throw new ReviewError(UNSURE);
      throw error;
    }
    let reply: R | null;
    try {
      reply = await call({
        credential,
        headers: { "Content-Type": txn.contentType, "Idempotency-Key": txn.key },
        body,
        timeoutMs: PUBLISH_TIMING.timeoutMs,
      });
    } catch (error) {
      // A refused redirect is an answer: the request was not delivered there.
      if (error instanceof ApiError && /redirect/i.test(error.message)) throw new ReviewError(error.message);
      reply = null;
    }
    const retry = !reply || reply.status >= 500 || reply.status === 429;
    // A Retry-After is saved with the request before anything else, then waited out in full, never cut short;
    // one too long for this call stops it, and a later call resends the saved request once it is over.
    const asked = retry ? reply?.retryAfter : null;
    if (asked != null) {
      const at = Date.now() + asked * 1000;
      txn.notBefore = Number.isFinite(at) ? Math.min(at, 8.64e15) : 8.64e15;
      await writePrivate(join(txnDir(), `${txn.id}.json`), JSON.stringify(txn));
    }
    if (!retry || attempt >= PUBLISH_TIMING.tries) return reply;
    if (asked == null) await new Promise((resolve) => setTimeout(resolve, PUBLISH_TIMING.retryMs));
  }
}

function askedToWait(ms: number): string {
  return (
    `Spacedock Review asked to wait ${Math.ceil(ms / 1000)} s. Try again after that: the same upload is resent, ` +
    "so no second copy is made."
  );
}

const UNSURE =
  "Not sure the upload reached Spacedock Review. The request was kept. Retry with the same file, question, link and device to confirm it." + RECOVER;

/** Reads the service's record of an accepted Briefing; null when it says it has none. */
async function acceptance(origin: string, credential: DeviceCredential, briefingId: string): Promise<Acceptance | null> {
  const reply = await apiCall(origin, "GET", PATHS.briefingAcceptance, { credential }, { b: briefingId });
  if (reply.status === 404) return null;
  if (reply.status !== 200 || !isShape(reply.body)) throw new ReviewError(UNSURE);
  return reply.body;
}

const shareOk = (origin: string, value: string | undefined): value is string =>
  typeof value === "string" && value.startsWith(`${origin}${SHARE_PREFIX}`) && /^[a-z2-7]{16}$/.test(value.slice(`${origin}${SHARE_PREFIX}`.length));

/** The file's record of an accepted send. */
function recordOf(txn: Transaction, shareUrl: string, roomId: string, version: number, expiresAt: string | undefined): PublishRecord {
  return {
    origin: txn.origin,
    path: txn.path,
    shareUrl,
    roomId,
    briefingId: txn.briefingId,
    version,
    question: txn.question,
    documentName: txn.documentName,
    publishedAt: new Date().toISOString(),
    expiresAt: isText(expiresAt) ? expiresAt : null,
  };
}

/** Turns an accepted publish into the file's record. Throws when the answer does not fit the request. */
async function acceptPublish(txn: Transaction, credential: DeviceCredential, reply: PublishTaken): Promise<PublishRecord> {
  const r = reply.body;
  if (!isShape(r) || r.briefingId !== txn.briefingId) throw new ReviewError(UNSURE);
  const { shareUrl } = r;
  if (!shareOk(txn.origin, shareUrl)) throw new ReviewError(UNSURE);
  // The publisher-authenticated readback confirms the Room, the version and the exact manifest.
  const a = await acceptance(txn.origin, credential, txn.briefingId);
  if (!a) throw new ReviewError(UNSURE);
  const manifest: object | undefined = a.manifest;
  if (
    a.briefingId !== txn.briefingId ||
    a.shareUrl !== shareUrl ||
    (txn.explicitCreate && r.roomId !== undefined && r.roomId !== a.roomId) ||
    (txn.explicitCreate && r.version !== undefined && r.version !== a.version) ||
    !isText(a.roomId) ||
    !/^room_[a-z2-7]+$/.test(a.roomId) ||
    a.version !== 1 ||
    a.baseBriefingId !== null ||
    !sameJson(manifest, txn.manifest)
  ) {
    throw new ReviewError(UNSURE);
  }
  return recordOf(txn, shareUrl, a.roomId, a.version, r.expiresAt);
}

/** Turns an accepted revise into the file's record. Throws when the answer does not fit the request. */
function acceptRevise(txn: Transaction, reply: ReviseTaken): PublishRecord {
  const r = reply.body;
  if (!isShape(r) || r.briefingId !== txn.briefingId) throw new ReviewError(UNSURE);
  const { shareUrl } = r;
  if (!shareOk(txn.origin, shareUrl)) throw new ReviewError(UNSURE);
  const base = txn.base!;
  if (r.roomId !== txn.roomId || r.baseBriefingId !== base.briefingId || shareUrl !== base.shareUrl || r.version !== base.version + 1) {
    throw new ReviewError(UNSURE);
  }
  return recordOf(txn, shareUrl, txn.roomId!, r.version, r.expiresAt);
}

/** A link the service no longer revises: revoked, disabled, expired or unknown. */
function linkGone(reply: Refused<ReviseReply>): boolean {
  if (reply.status === 410 || reply.status === 404) return true;
  const sentence = errorSentence(reply);
  return reply.status === 403 && (sentence === "room is revoked" || sentence === "room is disabled");
}

/** The reply when the service answered; throws when it did not, or asked to wait. */
function answered<R extends { status: number; retryAfter: number | null }>(reply: R | null): R {
  if (!reply || reply.status >= 500 || reply.status === 429) {
    if (reply?.retryAfter) throw new ReviewError(askedToWait(reply.retryAfter * 1000));
    throw new ReviewError(UNSURE);
  }
  // An undocumented 2xx is neither a receipt nor a definite refusal.
  if (reply.status < 400 && reply.status !== 200 && reply.status !== 201) throw new ReviewError(UNSURE);
  return reply;
}

/** Saves an accepted send's record and drops the saved request. */
async function keep(txn: Transaction, record: PublishRecord, expected?: PublishRecord | null): Promise<PublishRecord> {
  await saveRecord(record, expected);
  await dropTxn(txn);
  return record;
}

/**
 * The error for a definite refusal that no earlier rule explained, from its status and what errorCode and
 * errorSentence read from the reply.
 */
function refusal(txn: Transaction, credential: DeviceCredential, status: number, code: string | null, why: string | null): ReviewError {
  if (status === 422 && code === "device_secret_in_content") {
    return new ReviewError(
      "The document contains this computer's device credential, so it was not sent. Remove it from the file; " +
        "then end and redo this computer's pairing, since the credential may be exposed.",
    );
  }
  if (status === 401) return new ReviewError(notPaired(txn.origin));
  return new ReviewError(
    `Spacedock Review refused the upload (${status})${why ? `: ${redact(why, [credential.secret, credential.deviceId])}` : "."}`,
  );
}

/** Sends `txn` and settles it. Returns the record, or "gone" when a revise found its link no longer live. */
async function complete(txn: Transaction, credential: DeviceCredential, guard?: SendGuard): Promise<PublishRecord | "gone"> {
  if (txn.kind === "publish") {
    if (guard?.target) throw new ReviewError(PENDING);
    const reply = answered(await send(txn, credential, (init) => apiCall(txn.origin, "POST", PATHS.briefing, init), guard?.check));
    if (reply.status === 200 || reply.status === 201) return keep(txn, await acceptPublish(txn, credential, reply), guard?.target);
    // A definite refusal: this request is not sent again.
    await dropTxn(txn);
    throw refusal(txn, credential, reply.status, errorCode(reply), errorSentence(reply));
  }
  if (guard?.target === null) throw new ReviewError(PENDING);
  const reply = answered(
    await send(txn, credential, (init) => apiCall(txn.origin, "POST", PATHS.roomBriefing, init, { roomId: `${txn.roomId}` }), guard?.check),
  );
  if (reply.status === 200 || reply.status === 201) return keep(txn, acceptRevise(txn, reply), guard?.target);
  // A definite refusal: this request is not sent again.
  await dropTxn(txn);
  if (reply.status === 409 && errorCode(reply) === "STALE_BASE") {
    const latest = isShape(reply.body) && names(reply.body, "latest") && isShape(reply.body.latest) ? reply.body.latest.version : null;
    throw new ReviewError(
      `${txn.base!.shareUrl} has a newer version${!guard && isCount(latest) ? ` (version ${latest})` : ""} than the one ` +
        "this computer last sent, so nothing was sent and nothing was overwritten. Open the review to see the latest.",
    );
  }
  if (linkGone(reply)) return "gone";
  throw refusal(txn, credential, reply.status, errorCode(reply), errorSentence(reply));
}

/** Calls for one origin and file, queued in this process; the per-file lock covers other processes. */
const queues = new Map<string, Promise<unknown>>();

export async function publishMarkdown(path: string, question?: string, origin: string = REVIEW_ORIGIN, expectedUrl?: string): Promise<PublishResult> {
  if (expectedUrl !== undefined && !shareOk(origin, expectedUrl)) {
    throw new ReviewError("Give the full original share link from this publishing service.");
  }
  return queueSend(path, question, origin, expectedUrl);
}

/** First publication only. The agent cannot use the manual publish-or-revise fallback. */
export async function createMarkdown(path: string, question?: string, origin: string = REVIEW_ORIGIN): Promise<PublishResult> {
  return queueSend(path, question, origin, null);
}

// A URL pins a revision, null requires a fresh path, undefined keeps the panel's automatic behavior.
async function queueSend(path: string, question: string | undefined, origin: string, expectedUrl: string | null | undefined) {
  const real = isAbsolute(path) ? await realpath(path).catch(() => path) : path;
  const key = `${origin}\u0000${real}`;
  const run = (queues.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(() => withFileLock(key, () => publishLocked(path, question, origin, real, expectedUrl)));
  queues.set(key, run);
  const clear = () => {
    if (queues.get(key) === run) queues.delete(key);
  };
  run.then(clear, clear);
  return run;
}

/** Holds the cross-process lock for one origin and file while `work` runs. */
async function withFileLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  let release: () => Promise<void>;
  try {
    release = await acquireLockWait(await privateDir(stateDir(), txnDir()), `file-${sha256(key).slice(0, 32)}`, PUBLISH_TIMING.lockWaitMs);
  } catch (error) {
    if (error instanceof LockBusy) throw new ReviewError("Another Paseo on this computer is publishing this file now. Try again in a moment.");
    throw new ReviewError("The plugin's state folder is not private, so nothing was published.");
  }
  try {
    return await work();
  } finally {
    await release();
  }
}

const MISMATCH = "Cannot verify this file's original review. Check the original path and share link on the publishing computer.";
type BeforeSend = (txn: Transaction, body: Buffer) => Promise<void>;
interface SendGuard {
  target: PublishRecord | null;
  check: BeforeSend;
}

const SEPARATE = " Only if the user requests a separate review, use create: true with a fresh file path.";
const UNAVAILABLE = "The original review is no longer available." + SEPARATE;

async function checkedTarget(origin: string, path: string, expectedUrl: string | null): Promise<PublishRecord | null> {
  const records = await readRecordsForChange().catch(() => {
    throw new ReviewError(MISMATCH);
  });
  const matches = records.filter((r) => r.origin === origin && r.path === path);
  const [record] = matches;
  if (matches.length === 1 && (expectedUrl === null || record.shareUrl === expectedUrl) &&
      typeof record.expiresAt === "string" && Date.parse(record.expiresAt) <= Date.now()) {
    throw new ReviewError("This path already has a review that expired." + SEPARATE);
  }
  if (expectedUrl === null) {
    if (matches.length) {
      throw new ReviewError("This path already has a review. Use expectedUrl only if the original is still available." + SEPARATE);
    }
    return null;
  }
  if (matches.length !== 1 || record.shareUrl !== expectedUrl ||
      !/^room_[a-z2-7]+$/.test(record.roomId) || typeof record.briefingId !== "string" || !record.briefingId.trim() ||
      !Number.isSafeInteger(record.version) || record.version < 1 ||
      !(record.expiresAt === null || (typeof record.expiresAt === "string" && Date.parse(record.expiresAt) > Date.now()))) {
    throw new ReviewError(MISMATCH);
  }
  return record;
}

function matchesTarget(txn: Transaction, target: PublishRecord | null): boolean {
  if (!target) {
    return txn.kind === "publish" && txn.explicitCreate === true && !!txn.proof &&
      txn.roomId === undefined && txn.base === undefined;
  }
  return txn.kind === "revise" && !txn.explicitCreate && txn.roomId === target.roomId &&
    txn.base?.briefingId === target.briefingId && txn.base.version === target.version && txn.base.shareUrl === target.shareUrl;
}

async function sendExplicit(
  origin: string,
  real: string,
  target: PublishRecord | null,
  path: string,
  bytes: Buffer,
  wanted: string,
  credential: DeviceCredential,
  pending: Transaction | null,
): Promise<PublishResult> {
  // Pin the operation before inspecting any pending packet. Neither mode can fall back to the other.
  const kind = target ? "revise" : "publish";
  const checkTarget = async () => {
    const current = await readSource(path, origin);
    const device = await loadCredential(origin);
    if (current.real !== real || !current.bytes.equals(bytes) || device?.deviceId !== credential.deviceId ||
        device.secret !== credential.secret || !sameJson(await checkedTarget(origin, real, target?.shareUrl ?? null), target)) {
      throw new ReviewError(pending ? PENDING : MISMATCH);
    }
  };
  await checkTarget();
  if (
    pending && (
      !matchesTarget(pending, target) || pending.deviceId !== credential.deviceId ||
      pending.artifactSha256 !== sha256(bytes) || pending.question !== wanted ||
      pending.documentName !== documentNameOf(real) || typeof pending.key !== "string" ||
      !/^pub_[a-f0-9]{64}$/.test(pending.key) || typeof pending.contentType !== "string" ||
      typeof pending.briefingId !== "string" || !/^briefing:[a-f0-9]{32}$/.test(pending.briefingId)
    )
  ) {
    throw new ReviewError(PENDING);
  }
  const txn = pending ?? (await prepare(kind, origin, real, bytes, wanted, credential, target));
  const check: BeforeSend = async (saved, body) => {
    const boundary = /^multipart\/form-data; boundary=(spacedock-review-[a-f0-9]{24})$/.exec(saved.contentType)?.[1];
    if (!boundary || (saved.proof !== undefined && proof(saved, credential, body) !== saved.proof)) {
      throw new ReviewError(PENDING);
    }
    const expected = packet(bytes, saved.documentName, wanted, saved.briefingId, boundary, target ?? undefined);
    if (!expected.body.equals(body) || !sameJson(expected.manifest, saved.manifest)) {
      throw new ReviewError(PENDING);
    }
    // Binding checks, disk writes and Retry-After can all take time. Recheck before every POST.
    await checkTarget();
  };
  const done = await complete(txn, credential, { target, check });
  if (done === "gone") throw new ReviewError(UNAVAILABLE);
  return result(done, kind === "revise");
}

async function publishLocked(
  path: string,
  question: string | undefined,
  origin: string,
  lockedPath: string,
  expectedUrl: string | null | undefined,
): Promise<PublishResult> {
  const { real, bytes } = await readSource(path, origin);
  if (real !== lockedPath) throw new ReviewError(MISMATCH);
  const target = expectedUrl === undefined ? undefined : await checkedTarget(origin, real, expectedUrl);
  let credential: DeviceCredential | null;
  try {
    credential = await loadCredential(origin);
  } catch (error) {
    throw new ReviewError(
      `This computer's device credential for ${new URL(origin).host} cannot be used: ${
        error instanceof CredentialError ? error.message : "it cannot be read."
      } Check ${credentialPath(origin)}.`,
    );
  }
  if (!credential) throw new ReviewError(notPaired(origin));
  let bound: boolean;
  try {
    bound = await readBinding(origin, credential);
  } catch (error) {
    if (error instanceof ApiError && error.code === "device_credential_revoked") throw new ReviewError(notPaired(origin));
    throw new ReviewError(`Could not check this computer's pairing: ${error instanceof Error ? error.message : "no answer"}`);
  }
  if (!bound) throw new ReviewError(notPaired(origin));

  const text = bytes.toString("utf8");
  const wanted = questionOf(question, text, documentNameOf(real));

  // An earlier send of this file that was never settled comes first, and only as it was saved: the same bytes
  // and key, by the same device. It is never dropped on a guess (a 404 readback may only mean "not yet"); only
  // the service's answer settles it.
  const pending = await pendingFor(origin, real, target !== undefined);
  if (target !== undefined) return sendExplicit(origin, real, target, path, bytes, wanted, credential, pending);
  if (pending) {
    if (pending.deviceId !== credential.deviceId) {
      throw new ReviewError(
        "An earlier upload of this file was started with another device credential and is not settled, so it " +
          "is not resent under this one and nothing new was sent.",
      );
    }
    const done = await complete(pending, credential);
    if (done === "gone") await dropRecord(origin, real);
    else if (pending.artifactSha256 === sha256(bytes) && pending.question === wanted) return result(done);
    // The file changed since: the settled send is the base for the new content.
  }

  const live = (await readRecordsForChange()).find(
    (r) => r.origin === origin && r.path === real && !(r.expiresAt && Date.parse(r.expiresAt) <= Date.now()),
  );
  if (live) {
    const done = await complete(await prepare("revise", origin, real, bytes, wanted, credential, live), credential);
    if (done !== "gone") return result(done, true);
    await dropRecord(origin, real);
  }
  const done = await complete(await prepare("publish", origin, real, bytes, wanted, credential), credential);
  // Only a revise can find its link gone.
  if (done === "gone") throw new ReviewError(UNSURE);
  return result(done);
}

function result(record: PublishRecord, revised = record.version > 1): PublishResult {
  return { shareUrl: record.shareUrl, briefingId: record.briefingId, version: record.version, revised };
}
