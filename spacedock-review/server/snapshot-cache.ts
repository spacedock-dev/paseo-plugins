// The last snapshot the panel was shown for each share link, kept on disk so a review opens at once and
// the panel then reloads in the background. It holds a display projection only: never the Room cookie,
// CSRF token, device secret, a sign-in handoff or a draft scope. One file per link, mode 0600, written by
// rename. A file that cannot be read back as exactly what this module writes is ignored and removed.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hasShareShape, type ReviewSnapshot, reviewSnapshot } from "../shared/review";
import { deviceCredential, stateDir } from "./relay";

const FORMAT = 1;
/** At most this many links are kept; the least recently written go first. */
export const CACHE_MAX_ENTRIES = 40;
/** At most this many bytes in all (images included); one entry larger than a quarter of it is not kept. */
export const CACHE_MAX_BYTES = 32 * 1024 * 1024;

const cacheDir = () => join(stateDir(), "snapshots");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const fileOf = (link: string) => join(cacheDir(), `${sha(link)}.json`);

/**
 * Whose snapshot this is: the device credential bound at the link's origin now, as a digest of its id
 * (never the secret), or "guest" when none. After unpairing, or pairing another account, it differs.
 */
async function ownerOf(link: string): Promise<string> {
  const credential = await deviceCredential(new URL(link).origin);
  return credential ? `device:${sha(credential.deviceId)}` : "guest";
}

/** The projection that is stored: the fields the panel draws, and an owner's decide link and read errors left out. */
export function projection(snapshot: ReviewSnapshot): ReviewSnapshot {
  return {
    shareUrl: snapshot.shareUrl,
    briefingId: snapshot.briefingId,
    version: snapshot.version,
    question: snapshot.question,
    publishedAt: snapshot.publishedAt,
    artifactSha256: snapshot.artifactSha256,
    documentName: snapshot.documentName,
    mediaType: snapshot.mediaType,
    document: snapshot.document,
    ...(snapshot.images ? { images: snapshot.images } : {}),
    reviewerName: snapshot.reviewerName,
    publisherAccess: snapshot.publisherAccess,
    commentSource: snapshot.commentSource,
    publisherReadError: null,
    // An old read's authority to decide is never reused: the fresh read brings the button back.
    decideUrl: null,
    comments: snapshot.comments,
    decision: snapshot.decision,
    fetchedAt: snapshot.fetchedAt,
    ...(snapshot.publisherIncomplete ? { publisherIncomplete: true } : {}),
  };
}

let counter = 0;
/** Per link, the counter value of its latest clear. A write that began before it is dropped. */
const cleared = new Map<string, number>();

/** Marks the start of a read of `link`; hand the result to `storeSnapshot`. */
export function beginRead(): number {
  counter += 1;
  return counter;
}

async function removeIf(file: string, raw: string): Promise<void> {
  // Only the bytes that were judged bad are removed, never a replacement written meanwhile.
  const now = await readFile(file, "utf8").catch(() => null);
  if (now === raw) await rm(file, { force: true }).catch(() => undefined);
}

/** The stored snapshot for `link` if it is usable by whoever holds the credentials now, else null. */
export async function readSnapshot(link: string): Promise<ReviewSnapshot | null> {
  if (!hasShareShape(link)) return null;
  const file = fileOf(link);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    await rm(file, { force: true }).catch(() => undefined);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { format?: unknown; link?: unknown; owner?: unknown; snapshot?: unknown };
    const snapshot = reviewSnapshot.safeParse(parsed.snapshot);
    if (parsed.format !== FORMAT || parsed.link !== link || typeof parsed.owner !== "string" || !snapshot.success) {
      throw new Error("unusable");
    }
    if (snapshot.data.shareUrl !== link) throw new Error("unusable");
    // Another account's (or a guest's) snapshot is a miss, and is left for its own owner to be replaced.
    if (parsed.owner !== (await ownerOf(link))) return null;
    return snapshot.data;
  } catch {
    await removeIf(file, raw);
    return null;
  }
}

/** Keeps the cache inside its limits: oldest first. */
async function prune(): Promise<void> {
  const names = (await readdir(cacheDir()).catch(() => [])).filter((n) => n.endsWith(".json"));
  const entries = (
    await Promise.all(
      names.map(async (name) => {
        const info = await stat(join(cacheDir(), name)).catch(() => null);
        return info ? { name, size: info.size, at: info.mtimeMs } : null;
      }),
    )
  )
    .filter((e) => e !== null)
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  let bytes = 0;
  let kept = 0;
  for (const entry of entries) {
    bytes += entry.size;
    kept += 1;
    if (kept > CACHE_MAX_ENTRIES || bytes > CACHE_MAX_BYTES) {
      bytes -= entry.size;
      kept -= 1;
      await rm(join(cacheDir(), entry.name), { force: true }).catch(() => undefined);
    }
  }
}

/**
 * Stores a fresh read. Dropped when the link was cleared after the read began, or when an equal or newer
 * read is already stored (replies can arrive out of order). `began` comes from `beginRead`.
 */
export async function storeSnapshot(snapshot: ReviewSnapshot, began: number): Promise<void> {
  const link = snapshot.shareUrl;
  if (!hasShareShape(link) || (cleared.get(link) ?? 0) > began) return;
  const owner = await ownerOf(link);
  const existing = await readSnapshot(link);
  if (existing && existing.fetchedAt >= snapshot.fetchedAt) return;
  const text = JSON.stringify({ format: FORMAT, link, owner, snapshot: projection(snapshot) });
  if (Buffer.byteLength(text) > CACHE_MAX_BYTES / 4) return;
  await mkdir(cacheDir(), { recursive: true, mode: 0o700 });
  const file = fileOf(link);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  // A clear that came while this was written wins.
  if ((cleared.get(link) ?? 0) > began) {
    await rm(tmp, { force: true }).catch(() => undefined);
    return;
  }
  await rename(tmp, file);
  await chmod(file, 0o600);
  await utimes(file, new Date(), new Date()).catch(() => undefined);
  await prune();
}

/** Forgets a link whose reload Review refused for good (expired, withdrawn, closed, not found). */
export async function clearSnapshot(link: string): Promise<void> {
  counter += 1;
  cleared.set(link, counter);
  if (hasShareShape(link)) await rm(fileOf(link), { force: true }).catch(() => undefined);
}
