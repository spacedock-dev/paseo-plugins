// The last document the panel was shown for each share link, kept on disk so a review opens at once and
// the panel then reloads in the background. It holds the document projection and its images only: no
// comments, decision, reviewer, publisher or session data, and never the Room cookie, CSRF token, device
// secret, a sign-in handoff or a draft scope. One file per link (keyed by the canonical share link), mode
// 0600, written by rename. A file that cannot be read back as exactly what this module writes is ignored
// and removed.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hasShareShape, type ReviewSnapshot, type StoredDocument, storedDocument } from "../shared/review";
import { stateDir } from "./relay";

const FORMAT = 2;
/** At most this many links are kept; the least recently written go first. */
export const CACHE_MAX_ENTRIES = 40;
/** At most this many bytes in all (images included); one entry larger than a quarter of it is not kept. */
export const CACHE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Every read, write and removal of one link's file runs in this order, one at a time. So a refusal's removal
 * cannot interleave with a pending rename, and the cleanup of an unreadable file cannot remove a replacement
 * written meanwhile: nothing else touches that link's file while it runs.
 */
const chains = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  chains.set(key, run);
  void run.finally(() => chains.get(key) === run && chains.delete(key)).catch(() => undefined);
  return run;
}

const cacheDir = () => join(stateDir(), "snapshots");
const fileOf = (link: string) => join(cacheDir(), `${createHash("sha256").update(link).digest("hex")}.json`);

/** The document projection that is stored: what is the same for every reader of the link. */
export function projection(snapshot: ReviewSnapshot): StoredDocument {
  return storedDocument.parse(snapshot);
}

let counter = 0;
/** Per link, the counter value of its latest refusal. A write whose read began before it is dropped. */
const cleared = new Map<string, number>();
/** Links with a refusal's removal not yet done: no reader gets a stored document for them meanwhile. */
const purging = new Map<string, number>();

/** Marks the start of a read of a link; hand the result to `storeSnapshot`. */
export function beginRead(): number {
  counter += 1;
  return counter;
}

/** What is on disk for `link`, in the lock. An unreadable or unusable file is removed. */
async function load(link: string): Promise<StoredDocument | null> {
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
    const parsed = JSON.parse(raw) as { format?: unknown; link?: unknown; document?: unknown };
    const document = storedDocument.safeParse(parsed.document);
    if (parsed.format !== FORMAT || parsed.link !== link || !document.success || document.data.shareUrl !== link) {
      throw new Error("unusable");
    }
    return document.data;
  } catch {
    await rm(file, { force: true }).catch(() => undefined);
    return null;
  }
}

/** The stored document for `link`, or null: none stored, unusable, or the link was just refused. */
export function readSnapshot(link: string): Promise<StoredDocument | null> {
  if (!hasShareShape(link)) return Promise.resolve(null);
  if (purging.get(link)) return Promise.resolve(null);
  // A refusal that arrived while this waited its turn still wins.
  return exclusive(link, async () => (purging.get(link) ? null : await load(link)));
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
 * Stores a fresh read's document. Dropped when the link was refused after the read began, or when an equal or
 * newer read is already stored (replies can arrive out of order). `began` comes from `beginRead`.
 */
export function storeSnapshot(snapshot: ReviewSnapshot, began: number): Promise<void> {
  const link = snapshot.shareUrl;
  if (!hasShareShape(link)) return Promise.resolve();
  return exclusive(link, async () => {
    if ((cleared.get(link) ?? 0) > began) return;
    const existing = await load(link);
    // A later version is never replaced by an earlier one, nor a read by an older one of its version.
    if (existing && (existing.version > snapshot.version || (existing.version === snapshot.version && existing.fetchedAt >= snapshot.fetchedAt))) return;
    const text = JSON.stringify({ format: FORMAT, link, document: projection(snapshot) });
    if (Buffer.byteLength(text) > CACHE_MAX_BYTES / 4) return;
    await mkdir(cacheDir(), { recursive: true, mode: 0o700 });
    const file = fileOf(link);
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    // A refusal that came while this was written wins; its removal runs after this turn, so nothing is renamed after it.
    if ((cleared.get(link) ?? 0) > began) {
      await rm(tmp, { force: true }).catch(() => undefined);
      return;
    }
    await rename(tmp, file);
    await chmod(file, 0o600);
    await utimes(file, new Date(), new Date()).catch(() => undefined);
    await prune();
  });
}

type RefusalListener = (event: { link: string; message: string }) => void;
const listeners = new Set<RefusalListener>();

/** Tells `listener` of every refused link until `signal` aborts. */
export function watchRefusals(listener: RefusalListener, signal: AbortSignal): void {
  if (signal.aborted) return;
  listeners.add(listener);
  signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
}

/**
 * Forgets a link Review refused for good (expired, withdrawn, closed, not found) and tells every open panel.
 * From the call on no reader gets the stored document; a write whose read began earlier never lands.
 */
export async function clearSnapshot(link: string, message: string): Promise<void> {
  counter += 1;
  cleared.set(link, counter);
  purging.set(link, (purging.get(link) ?? 0) + 1);
  for (const listener of listeners) {
    try {
      listener({ link, message });
    } catch {
      // One listener's failure does not stop the others.
    }
  }
  try {
    if (hasShareShape(link)) await exclusive(link, () => rm(fileOf(link), { force: true }).catch(() => undefined));
  } finally {
    const left = (purging.get(link) ?? 1) - 1;
    if (left > 0) purging.set(link, left);
    else purging.delete(link);
  }
}
