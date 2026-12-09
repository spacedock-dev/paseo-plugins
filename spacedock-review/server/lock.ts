// The plugin's private folders and a lock that holds across processes (two Paseo daemons on one computer).
// A private folder is used only when it is a real folder (not a symbolic link) of this user with mode 700,
// so nothing the plugin writes or deletes there can land in another folder, such as rr's credentials.
//
// The lock is a folder made by renaming a fully written temporary folder into place, so it always holds its
// owner record (a random token, the pid, and on Linux the process start time). It is taken over only when
// that owner process is gone, whatever the lock's age, and taken over or released by renaming it to a unique
// tombstone and checking the tombstone is the one judged; a lock path is never removed directly.
//
// Known limits, both to be replaced by an OS-level lock later:
// (1) a three-way race on a stale lock can let two owners in (a taker's rename-back can fail when a third has
//     taken the path meanwhile);
// (2) on storage shared with another host, the pid and start-time check cannot see that host's process, so its
//     live lock can be taken.
// Also, where /proc is not available (macOS), a dead owner's pid reused by an unrelated process makes its lock
// look alive, so it waits until that process ends.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export class PrivateDirError extends Error {}
/** Another process (or another run in this one) holds the lock. */
export class LockBusy extends Error {}

const uid = () => (typeof process.getuid === "function" ? process.getuid() : -1);

/** Throws unless `dir` is a real folder of this user with mode 700. */
export async function checkPrivateDir(dir: string): Promise<void> {
  let info;
  try {
    info = await lstat(dir);
  } catch {
    throw new PrivateDirError("The plugin's state folder cannot be read.");
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new PrivateDirError("The plugin's state folder is not a real folder.");
  if (uid() !== -1 && info.uid !== uid()) throw new PrivateDirError("The plugin's state folder belongs to another user.");
  if ((info.mode & 0o777) !== 0o700) throw new PrivateDirError("The plugin's state folder is not private (mode 700).");
}

/**
 * Creates `dir` (and its parents up to `root`) as private folders when missing, then checks `root` and every
 * folder below it on the way to `dir`.
 */
export async function privateDir(root: string, dir: string = root): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const chain: string[] = [];
  for (let d = dir; ; d = dirname(d)) {
    chain.unshift(d);
    if (d === root || dirname(d) === d) break;
  }
  for (const d of chain) await checkPrivateDir(d);
  return dir;
}

/** The start time of process `pid` (clock ticks since boot, from /proc), or null where it cannot be read. */
export async function processStart(pid: number): Promise<string | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    // Fields after the command name, which is in parentheses and may hold spaces: starttime is field 22.
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return rest[19] ?? null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

interface Owner {
  token: string;
  pid: number;
  start: string | null;
}

function ownerOf(raw: string): Owner | null {
  try {
    const o = JSON.parse(raw) as Partial<Owner>;
    if (typeof o.token !== "string" || typeof o.pid !== "number" || !Number.isInteger(o.pid) || o.pid <= 0) return null;
    return { token: o.token, pid: o.pid, start: typeof o.start === "string" ? o.start : null };
  } catch {
    return null;
  }
}

/** True while the lock's owner process runs: same pid and, where readable, the same start time. */
async function ownerAlive(owner: Owner): Promise<boolean> {
  if (!pidAlive(owner.pid)) return false;
  if (owner.start === null) return true;
  const now = await processStart(owner.pid);
  return now === null || now === owner.start;
}

const readOwner = (lock: string) => readFile(join(lock, "owner"), "utf8");

/**
 * Moves `lock` aside to a unique tombstone and removes it only when the tombstone's owner record is exactly
 * `expected` (the one judged stale, or our own). Otherwise the tombstone is put back. True when removed.
 */
async function removeIfOwner(dir: string, lock: string, expected: string): Promise<boolean> {
  const tomb = join(dir, `.tomb-${randomBytes(8).toString("hex")}`);
  try {
    await rename(lock, tomb);
  } catch {
    return false;
  }
  const found = await readOwner(tomb).catch(() => null);
  if (found === expected) {
    await rm(tomb, { recursive: true, force: true });
    return true;
  }
  // Someone else's lock was moved: put it back (if a third holder took the path meanwhile, leave it aside).
  await rename(tomb, lock).catch(() => {});
  return false;
}

/**
 * Takes the lock `name` in the private folder `dir`. Returns the release function; throws LockBusy while a
 * live owner holds it. A lock whose owner process is gone is taken over.
 */
export async function acquireLock(dir: string, name: string): Promise<() => Promise<void>> {
  await checkPrivateDir(dir);
  const lock = join(dir, `${name}.lock`);
  const mine = JSON.stringify({ token: randomBytes(16).toString("hex"), pid: process.pid, start: await processStart(process.pid) });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // Written in full first, then renamed into place: the lock never exists without its owner record.
    const staging = join(dir, `.new-${randomBytes(8).toString("hex")}`);
    await mkdir(staging, { mode: 0o700 });
    try {
      await writeFile(join(staging, "owner"), mine, { mode: 0o600 });
      await rename(staging, lock);
      return async () => {
        await removeIfOwner(dir, lock, mine);
      };
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOTDIR" && code !== "EISDIR") throw error;
    }
    const info = await lstat(lock).catch(() => null);
    if (!info) continue;
    if (info.isSymbolicLink() || !info.isDirectory()) throw new LockBusy("The lock is not a folder.");
    const raw = await readOwner(lock).catch(() => null);
    if (raw === null) throw new LockBusy("Another Paseo on this computer is doing this now.");
    const owner = ownerOf(raw);
    // A live owner keeps its lock, however old. Only an owner that is gone (or a record no process wrote) is stale.
    if (owner && (await ownerAlive(owner))) throw new LockBusy("Another Paseo on this computer is doing this now.");
    await removeIfOwner(dir, lock, raw);
  }
  throw new LockBusy("Another Paseo on this computer is doing this now.");
}

/** Like acquireLock, but waits (polling) up to `timeoutMs` while another holder has it. */
export async function acquireLockWait(dir: string, name: string, timeoutMs: number): Promise<() => Promise<void>> {
  const until = performance.now() + timeoutMs;
  for (;;) {
    try {
      return await acquireLock(dir, name);
    } catch (error) {
      if (!(error instanceof LockBusy) || performance.now() >= until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
