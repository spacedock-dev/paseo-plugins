// The plugin's private folders and a lock that holds across processes (two Paseo daemons on one computer).
// A private folder is used only when it is a real folder (not a symbolic link) of this user with mode 700,
// so nothing the plugin writes or deletes there can land in another folder, such as rr's credentials.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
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

/** How long a lock may go without its holder touching it before another process may take it. */
export const LOCK_TIMING = { staleMs: 120_000, heartbeatMs: 20_000 };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Takes the lock `name` in the private folder `dir`: a folder made with mkdir, which only one process can
 * create. It holds the owner's pid and is touched while held. A lock whose owner is gone, or that has not been
 * touched for `staleMs`, is stale and is taken over. Returns the release function; throws LockBusy otherwise.
 */
export async function acquireLock(dir: string, name: string): Promise<() => Promise<void>> {
  await checkPrivateDir(dir);
  const lock = join(dir, `${name}.lock`);
  const token = randomBytes(8).toString("hex");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lock, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let stale = false;
      try {
        const info = await lstat(lock);
        if (info.isSymbolicLink() || !info.isDirectory()) throw new LockBusy("The lock is not a folder.");
        const owner = (await readFile(join(lock, "owner"), "utf8").catch(() => "")).split(" ");
        const pid = Number(owner[0]);
        const age = Date.now() - info.mtimeMs;
        stale = (Number.isInteger(pid) && pid > 0 && !alive(pid)) || age > LOCK_TIMING.staleMs;
      } catch (inner) {
        if (inner instanceof LockBusy) throw inner;
        stale = false;
      }
      if (!stale || attempt > 0) throw new LockBusy("Another Paseo on this computer is doing this now.");
      await rm(lock, { recursive: true, force: true });
      continue;
    }
    await writeFile(join(lock, "owner"), `${process.pid} ${token}`, { mode: 0o600 });
    const heartbeat = setInterval(() => {
      const now = new Date();
      void utimes(lock, now, now).catch(() => {});
    }, LOCK_TIMING.heartbeatMs);
    heartbeat.unref?.();
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      // Only our own lock is removed: a takeover after we went stale is left alone.
      const owner = await readFile(join(lock, "owner"), "utf8").catch(() => "");
      if (owner === `${process.pid} ${token}`) await rm(lock, { recursive: true, force: true });
    };
  }
  throw new LockBusy("Another Paseo on this computer is doing this now.");
}
