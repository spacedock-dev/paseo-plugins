// Publishes a Markdown file to Spacedock Review over the service's own API (/publish.md, /revise.md), with
// this computer's device credential, and only once that credential is bound to the person's account: an
// anonymous publish would not show on their Home. The same file sent again revises its live link (same
// share link, next version); a revoked or expired link is published anew. Each request is saved (exact bytes
// and Idempotency-Key) before it is sent, and a retry sends only those same bytes.
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, sep } from "node:path";
import { REVIEW_ORIGIN } from "../shared/review";
import { CredentialError, credentialPath, type DeviceCredential, loadCredential } from "./credential";
import { redact, ReviewError, rrCredentialDir, stateDir } from "./relay";
import { ApiError, apiCall, type ApiReply, errorCode, errorSentence, readBinding } from "./review-api";
import { isObject } from "./strict-json";

/** The package limit: Briefing plus artifact bytes. */
export const MAX_PACKAGE_BYTES = 1024 * 1024;
const ARTIFACT_ID = "artifact:plan";

/** Waits between tries of an unanswered send; tests shorten it. */
export const PUBLISH_TIMING = { retryMs: 2_000, tries: 3, timeoutMs: 30_000 };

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
  roomId?: string;
  base?: { briefingId: string; version: number; shareUrl: string };
}

const recordsFile = () => join(stateDir(), "publishes.json");
const txnDir = () => join(stateDir(), "publishing");

async function writePrivate(file: string, data: string | Buffer): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, file);
}

/** The plugin's own publish records, newest first. Unreadable records are skipped. */
export async function readPublishRecords(): Promise<PublishRecord[]> {
  try {
    const raw = JSON.parse(await readFile(recordsFile(), "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is PublishRecord =>
        isObject(r) && typeof r.shareUrl === "string" && typeof r.path === "string" && typeof r.roomId === "string",
    );
  } catch {
    return [];
  }
}

async function saveRecord(record: PublishRecord): Promise<void> {
  const others = (await readPublishRecords()).filter((r) => !(r.origin === record.origin && r.path === record.path));
  await writePrivate(recordsFile(), JSON.stringify([record, ...others].slice(0, 500)));
}

async function dropRecord(origin: string, path: string): Promise<void> {
  const all = await readPublishRecords();
  const kept = all.filter((r) => !(r.origin === origin && r.path === path));
  if (kept.length !== all.length) await writePrivate(recordsFile(), JSON.stringify(kept));
}

async function pendingFor(origin: string, path: string): Promise<Transaction | null> {
  let names: string[] = [];
  try {
    names = (await readdir(txnDir())).filter((n) => n.endsWith(".json"));
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const txn = JSON.parse(await readFile(join(txnDir(), name), "utf8")) as Transaction;
      if (txn.origin === origin && txn.path === path) return txn;
    } catch {
      // Unreadable: leave it.
    }
  }
  return null;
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

/** Checks the path and reads the file. Refuses symlinks, dot-named files and the private state folders. */
async function readSource(path: string): Promise<{ real: string; bytes: Buffer }> {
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
  const real = await realpath(path);
  const parts = real.split(sep);
  if (basename(real).startsWith(".") || parts.includes(".review") || parts.includes(".git")) {
    throw new ReviewError("That file is in a private or hidden place and is not published.");
  }
  for (const privateDir of [stateDir(), rrCredentialDir()]) {
    const resolved = await realpath(privateDir).catch(() => privateDir);
    if (real === resolved || real.startsWith(resolved + sep)) {
      throw new ReviewError("That file is in a private or hidden place and is not published.");
    }
  }
  const bytes = await readFile(real);
  if (bytes.length > MAX_PACKAGE_BYTES - 4096) throw new ReviewError("The file is too large to publish (the limit is 1 MiB).");
  return { real, bytes };
}

/** Builds and saves a new request for `bytes`; nothing is sent here. */
async function prepare(
  kind: Transaction["kind"],
  origin: string,
  path: string,
  bytes: Buffer,
  question: string,
  base?: PublishRecord,
): Promise<Transaction> {
  const documentName = documentNameOf(path);
  const artifactSha256 = sha256(bytes);
  const briefingId = `briefing:${randomBytes(16).toString("hex")}`;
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
  const boundary = `spacedock-review-${randomBytes(12).toString("hex")}`;
  const body = multipart(boundary, [
    ...(base ? [{ name: "baseBriefingId", data: Buffer.from(base.briefingId) }] : []),
    { name: "manifest", filename: "manifest.json", type: "application/json", data: Buffer.from(JSON.stringify(manifest)) },
    { name: "briefing", filename: "briefing.json", type: "application/json", data: briefing },
    { name: ARTIFACT_ID, filename: documentName, type: "text/markdown", data: bytes },
  ]);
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
    ...(base
      ? { roomId: base.roomId, base: { briefingId: base.briefingId, version: base.version, shareUrl: base.shareUrl } }
      : {}),
  };
  // The exact bytes and key are on disk before the first send.
  await writePrivate(join(txnDir(), `${txn.id}.bin`), body);
  await writePrivate(join(txnDir(), `${txn.id}.json`), JSON.stringify(txn));
  return txn;
}

/** Sends the saved request, retrying an unanswered or busy send with the same bytes and key only. */
async function send(txn: Transaction, credential: DeviceCredential): Promise<ApiReply | null> {
  const body = await readFile(join(txnDir(), `${txn.id}.bin`));
  const url = txn.kind === "publish" ? `${txn.origin}/api/briefing` : `${txn.origin}/api/room/${txn.roomId}/briefing`;
  for (let attempt = 1; ; attempt += 1) {
    let reply: ApiReply | null = null;
    try {
      reply = await apiCall(url, {
        method: "POST",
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
    if (!retry || attempt >= PUBLISH_TIMING.tries) return reply;
    const wait = Math.min((reply?.retryAfter ?? 0) * 1000 || PUBLISH_TIMING.retryMs, 10_000);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

const UNSURE =
  "Not sure the upload reached Spacedock Review. Send it again: the same upload is resent, so no second copy is made.";

/** Reads the service's record of an accepted Briefing; null when it says it has none. */
async function acceptance(origin: string, credential: DeviceCredential, briefingId: string): Promise<Record<string, unknown> | null> {
  const reply = await apiCall(`${origin}/api/briefing/${briefingId}/acceptance`, { credential });
  if (reply.status === 404) return null;
  if (reply.status !== 200 || !isObject(reply.body)) throw new ReviewError(UNSURE);
  return reply.body;
}

const shareOk = (origin: string, value: unknown): value is string =>
  typeof value === "string" && value.startsWith(`${origin}/r/`) && /^[a-z2-7]{16}$/.test(value.slice(`${origin}/r/`.length));

/** Turns an accepted send into the file's record. Throws when the answer does not fit the request. */
async function accept(txn: Transaction, credential: DeviceCredential, reply: ApiReply): Promise<PublishRecord> {
  const r = reply.body;
  if (!isObject(r) || r.briefingId !== txn.briefingId || !shareOk(txn.origin, r.shareUrl)) throw new ReviewError(UNSURE);
  let roomId: string;
  let version: number;
  if (txn.kind === "revise") {
    const base = txn.base!;
    if (r.roomId !== txn.roomId || r.baseBriefingId !== base.briefingId || r.shareUrl !== base.shareUrl || r.version !== base.version + 1) {
      throw new ReviewError(UNSURE);
    }
    roomId = txn.roomId!;
    version = base.version + 1;
  } else {
    // The publisher-authenticated readback confirms the Room, the version and the exact manifest.
    const a = await acceptance(txn.origin, credential, txn.briefingId);
    if (
      !a ||
      a.briefingId !== txn.briefingId ||
      a.shareUrl !== r.shareUrl ||
      typeof a.roomId !== "string" ||
      !/^room_[a-z2-7]+$/.test(a.roomId) ||
      a.version !== 1 ||
      a.baseBriefingId !== null ||
      !sameJson(a.manifest, txn.manifest)
    ) {
      throw new ReviewError(UNSURE);
    }
    roomId = a.roomId;
    version = 1;
  }
  return {
    origin: txn.origin,
    path: txn.path,
    shareUrl: r.shareUrl as string,
    roomId,
    briefingId: txn.briefingId,
    version,
    question: txn.question,
    documentName: txn.documentName,
    publishedAt: new Date().toISOString(),
    expiresAt: typeof r.expiresAt === "string" ? r.expiresAt : null,
  };
}

/** A link the service no longer revises: revoked, disabled, expired or unknown. */
function linkGone(reply: ApiReply): boolean {
  if (reply.status === 410 || reply.status === 404) return true;
  const sentence = errorSentence(reply);
  return reply.status === 403 && (sentence === "room is revoked" || sentence === "room is disabled");
}

/** Sends `txn` and settles it. Returns the record, or "gone" when a revise found its link no longer live. */
async function complete(txn: Transaction, credential: DeviceCredential): Promise<PublishRecord | "gone"> {
  const reply = await send(txn, credential);
  if (!reply || reply.status >= 500 || reply.status === 429) {
    const wait = reply?.status === 429 && reply.retryAfter ? ` Spacedock Review asked to wait ${reply.retryAfter} s.` : "";
    throw new ReviewError(`${UNSURE}${wait}`);
  }
  if (reply.status === 200 || reply.status === 201) {
    const record = await accept(txn, credential, reply);
    await saveRecord(record);
    await dropTxn(txn);
    return record;
  }
  // A definite refusal: this request is not sent again.
  await dropTxn(txn);
  const code = errorCode(reply);
  if (txn.kind === "revise" && reply.status === 409 && code === "STALE_BASE") {
    const latest = isObject(reply.body) && isObject(reply.body.latest) ? reply.body.latest.version : null;
    throw new ReviewError(
      `${txn.base!.shareUrl} has a newer version${typeof latest === "number" ? ` (version ${latest})` : ""} than the one ` +
        "this computer last sent, so nothing was sent and nothing was overwritten. Open the review to see the latest.",
    );
  }
  if (txn.kind === "revise" && linkGone(reply)) return "gone";
  if (reply.status === 422 && code === "device_secret_in_content") {
    throw new ReviewError(
      "The document contains this computer's device credential, so it was not sent. Remove it from the file; " +
        "then end and redo this computer's pairing, since the credential may be exposed.",
    );
  }
  if (reply.status === 401) throw new ReviewError(notPaired(txn.origin));
  const why = errorSentence(reply);
  throw new ReviewError(
    `Spacedock Review refused the upload (${reply.status})${why ? `: ${redact(why, [credential.secret, credential.deviceId])}` : "."}`,
  );
}

export async function publishMarkdown(path: string, question?: string, origin: string = REVIEW_ORIGIN): Promise<PublishResult> {
  const { real, bytes } = await readSource(path);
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

  // An earlier send of this file that was never settled comes first.
  const pending = await pendingFor(origin, real);
  if (pending) {
    if (pending.artifactSha256 === sha256(bytes) && pending.question === wanted) {
      const done = await complete(pending, credential);
      if (done !== "gone") return result(done);
    } else {
      const a = await acceptance(origin, credential, pending.briefingId);
      if (a) {
        // It was accepted after all: remember it, then send the new content as its next version.
        const shareUrl = typeof a.shareUrl === "string" ? a.shareUrl : null;
        if (shareUrl && typeof a.roomId === "string" && typeof a.version === "number") {
          await saveRecord({
            origin,
            path: real,
            shareUrl,
            roomId: a.roomId,
            briefingId: pending.briefingId,
            version: a.version,
            question: pending.question,
            documentName: pending.documentName,
            publishedAt: new Date().toISOString(),
            expiresAt: typeof a.expiresAt === "string" ? a.expiresAt : null,
          });
        }
      }
      await dropTxn(pending);
    }
  }

  const live = (await readPublishRecords()).find(
    (r) => r.origin === origin && r.path === real && !(r.expiresAt && Date.parse(r.expiresAt) <= Date.now()),
  );
  if (live) {
    const done = await complete(await prepare("revise", origin, real, bytes, wanted, live), credential);
    if (done !== "gone") return result(done, true);
    await dropRecord(origin, real);
  }
  const done = await complete(await prepare("publish", origin, real, bytes, wanted), credential);
  // Only a revise can find its link gone.
  if (done === "gone") throw new ReviewError(UNSURE);
  return result(done);
}

function result(record: PublishRecord, revised = record.version > 1): PublishResult {
  return { shareUrl: record.shareUrl, briefingId: record.briefingId, version: record.version, revised };
}
