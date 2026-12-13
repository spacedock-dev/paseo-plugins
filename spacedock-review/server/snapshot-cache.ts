// The last snapshot the panel was shown for each share link, kept on disk so a review opens at once and
// the panel then reloads in the background. It holds a display projection only: never the Room cookie,
// CSRF token, device secret, a sign-in handoff or a draft scope. One file per link, mode 0600, written by
// rename. A file that cannot be read back as exactly what this module writes is ignored and removed.
import { createHash, randomBytes } from "node:crypto";
import { chmod, link, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hasShareShape, type ReviewSnapshot, reviewSnapshot } from "../shared/review";
import { identityOf, stateDir } from "./relay";

const FORMAT = 1;
/** At most this many links are kept; the least recently written go first. */
export const CACHE_MAX_ENTRIES = 40;
/** At most this many bytes in all (images included); one entry larger than a quarter of it is not kept. */
export const CACHE_MAX_BYTES = 32 * 1024 * 1024;

/** One store at a time per link, so the check against what is stored and the rename cannot interleave. */
const chains = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  chains.set(key, run);
  void run.finally(() => chains.get(key) === run && chains.delete(key)).catch(() => undefined);
  return run;
}

const cacheDir = () => join(stateDir(), "snapshots");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const fileOf = (link: string) => join(cacheDir(), `${sha(link)}.json`);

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

/**
 * Removes the file whose bytes were judged bad, never a replacement renamed in meanwhile: the file is moved
 * aside first (one step), and what was moved is removed only if it is those bytes; anything else goes back
 * unless something newer already took its place.
 */
async function removeIf(file: string, raw: string): Promise<void> {
  const aside = `${file}.${randomBytes(4).toString("hex")}.bad`;
  try {
    await rename(file, aside);
  } catch {
    return;
  }
  const moved = await readFile(aside, "utf8").catch(() => null);
  if (moved !== raw) await link(aside, file).catch(() => undefined);
  await rm(aside, { force: true }).catch(() => undefined);
}

/** The stored snapshot for `link` if it is usable by whoever holds the credentials now, else null. */
export async function readSnapshot(link: string, as?: string | null): Promise<ReviewSnapshot | null> {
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
    if (parsed.owner !== (as === undefined ? (await identityOf(link)).owner : as)) return null;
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
export function storeSnapshot(snapshot: ReviewSnapshot, began: number, owner: string | null): Promise<void> {
  return exclusive(snapshot.shareUrl, () => store(snapshot, began, owner));
}

async function store(snapshot: ReviewSnapshot, startedAt: number, owner: string | null): Promise<void> {
  const link = snapshot.shareUrl;
  // `owner` is who the read started as; with no session there is no one to keep it for.
  if (!hasShareShape(link) || owner === null || (cleared.get(link) ?? 0) > startedAt) return;
  // Held only while that identity still reads this link: a replaced session or another pairing ends it.
  if ((await identityOf(link)).owner !== owner) return;
  let began = startedAt;
  const existing = await readSnapshot(link, owner);
  if (existing) {
    // Access to the publisher's comments is gone: the copy that held them goes, and so does any write that
    // began before this one. What was read without them stays only if it is whole.
    if (existing.publisherAccess && !snapshot.publisherAccess) {
      counter += 1;
      cleared.set(link, counter);
      began = counter;
      await rm(fileOf(link), { force: true }).catch(() => undefined);
      if (snapshot.partial) return;
    } else {
      // A later version is never replaced by an earlier one, nor a read by an older one of its version.
      if (existing.version > snapshot.version) return;
      if (existing.version === snapshot.version && existing.fetchedAt >= snapshot.fetchedAt) return;
      // A read with a part missing does not replace the complete one of the same version.
      if (existing.version === snapshot.version && snapshot.partial) return;
    }
  }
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
  // The same, for a clear that came while the rename was under way: it already ran, so the file goes now.
  if ((cleared.get(link) ?? 0) > began) {
    await rm(file, { force: true }).catch(() => undefined);
    return;
  }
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
