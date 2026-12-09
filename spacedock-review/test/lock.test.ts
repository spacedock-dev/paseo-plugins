// The cross-process lock: taken over only when its owner is gone, and moved aside atomically before removal.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireLock, LockBusy, processStart } from "../server/lock";

// Lets one test make the lock's owner write fail; every other call goes to the real module.
const failOwnerWrite = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: (...args: Parameters<typeof real.writeFile>) =>
      failOwnerWrite.on && String(args[0]).endsWith("owner")
        ? Promise.reject(Object.assign(new Error("no space left"), { code: "ENOSPC" }))
        : real.writeFile(...args),
  };
});

let dir: string;
const lock = () => join(dir, "demo.lock");
const owner = (o: object) => JSON.stringify(o);

async function placeLock(record: string, ageSeconds = 0): Promise<void> {
  await mkdir(lock(), { mode: 0o700 });
  await writeFile(join(lock(), "owner"), record, { mode: 0o600 });
  if (ageSeconds) {
    const then = Date.now() / 1000 - ageSeconds;
    await utimes(join(lock(), "owner"), then, then);
    await utimes(lock(), then, then);
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sdr-lock-"));
  await (await import("node:fs/promises")).chmod(dir, 0o700);
});
afterEach(() => {
  failOwnerWrite.on = false;
  return rm(dir, { recursive: true, force: true });
});

describe("fix round 2: lock ownership", () => {
  it("never takes over a live owner's lock, however old", async () => {
    const live = owner({ token: "other", pid: process.pid, start: await processStart(process.pid) });
    await placeLock(live, 24 * 3600);
    await expect(acquireLock(dir, "demo")).rejects.toBeInstanceOf(LockBusy);
    expect(await readFile(join(lock(), "owner"), "utf8")).toBe(live);
  });

  it("takes over a lock whose owner pid is gone, leaving no tombstone", async () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    await placeLock(owner({ token: "other", pid: dead, start: null }));
    const release = await acquireLock(dir, "demo");
    expect(JSON.parse(await readFile(join(lock(), "owner"), "utf8"))).toMatchObject({ pid: process.pid });
    await release();
    expect(await readdir(dir)).toEqual([]);
  });

  it.runIf(process.platform === "linux")("treats a live pid with another start time as a reused pid, so stale", async () => {
    await placeLock(owner({ token: "other", pid: process.pid, start: "1" }));
    const release = await acquireLock(dir, "demo");
    await release();
  });

  it("release removes only its own lock: a lock another owner put in its place stays", async () => {
    const release = await acquireLock(dir, "demo");
    await rm(lock(), { recursive: true });
    const other = owner({ token: "other", pid: process.pid, start: await processStart(process.pid) });
    await placeLock(other);
    await release();
    expect(await readFile(join(lock(), "owner"), "utf8")).toBe(other);
    expect((await readdir(dir)).sort()).toEqual(["demo.lock"]);
  });

  it("a held lock is busy for a second taker in the same process", async () => {
    const release = await acquireLock(dir, "demo");
    await expect(acquireLock(dir, "demo")).rejects.toBeInstanceOf(LockBusy);
    await release();
    await (await acquireLock(dir, "demo"))();
  });

  it("a failed owner write leaves no staging folder behind", async () => {
    failOwnerWrite.on = true;
    await expect(acquireLock(dir, "demo")).rejects.toThrow(/no space left/);
    expect(await readdir(dir)).toEqual([]);
  });
});
