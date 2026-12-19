// Refusal and cleanup order on the stored document: a refusal wins over any pending store or rename for its
// link, a reader never gets a purged document, and the cleanup of an unreadable entry never removes a valid
// replacement. The file system calls are held at chosen points to make the overlap happen.
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, roomCookie, SHARE, tempState } from "./helpers";

const io = vi.hoisted(() => ({
  holdRename: null as null | { after: boolean; entered: () => void; resume: Promise<void> },
  holdRm: null as null | { entered: () => void; resume: Promise<void> },
  failRead: false,
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      if (io.failRead && String(args[0]).includes("/snapshots/")) {
        io.failRead = false;
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }
      return fs.readFile(...args);
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      const hold = String(args[1]).includes("/snapshots/") ? io.holdRename : null;
      if (hold && !hold.after) {
        io.holdRename = null;
        hold.entered();
        await hold.resume;
      }
      const done = await fs.rename(...args);
      if (hold?.after) {
        io.holdRename = null;
        hold.entered();
        await hold.resume;
      }
      return done;
    },
    rm: async (...args: Parameters<typeof fs.rm>) => {
      const hold = io.holdRm;
      if (hold && String(args[0]).includes("/snapshots/") && String(args[0]).endsWith(".json")) {
        io.holdRm = null;
        hold.entered();
        await hold.resume;
      }
      return fs.rm(...args);
    },
  };
});

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(() => state.cleanup());

const dir = () => join(state.dir, "paseo-spacedock-review", "snapshots");
const gate = () => {
  let release!: () => void;
  const resume = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => (entered = resolve));
  return { release, resume, entered, reached };
};

async function seed() {
  mockFetch(() => json(enterAnswer(), { cookies: [roomCookie()] }));
  const { openReview } = await import("../server/relay");
  const cache = await import("../server/snapshot-cache");
  const base = await openReview(SHARE);
  await cache.storeSnapshot(base, cache.beginRead());
  return { base, ...cache };
}
const EXPIRED = "Expired. This review has expired.";

it("a refusal wins over a rename that is already pending (F17)", async () => {
  const { base, storeSnapshot, beginRead, clearSnapshot, readSnapshot } = await seed();
  const g = gate();
  io.holdRename = { after: false, entered: g.entered, resume: g.resume };
  const began = beginRead();
  const pending = storeSnapshot({ ...base, version: 3, fetchedAt: "2099-01-01T00:00:00.000Z" }, began);
  await g.reached;
  const refused = clearSnapshot(SHARE, EXPIRED);
  g.release();
  await Promise.all([pending, refused]);
  expect(await readSnapshot(SHARE)).toBeNull();
  expect((await readdir(dir())).filter((n) => n.endsWith(".json"))).toEqual([]);
});

it("a reader never gets the document between a late rename and the refusal's removal (F19)", async () => {
  const { base, storeSnapshot, beginRead, clearSnapshot, readSnapshot } = await seed();
  const g = gate();
  io.holdRename = { after: true, entered: g.entered, resume: g.resume };
  const pending = storeSnapshot({ ...base, version: 3, fetchedAt: "2099-01-01T00:00:00.000Z" }, beginRead());
  await g.reached;
  // The file is on disk now; the refusal arrives before the removal ran.
  const refused = clearSnapshot(SHARE, EXPIRED);
  const reader = readSnapshot(SHARE);
  g.release();
  expect(await reader).toBeNull();
  await Promise.all([pending, refused]);
  expect(await readSnapshot(SHARE)).toBeNull();
});

it("cleanup of an unreadable entry does not delete a valid replacement written meanwhile (F23)", async () => {
  const { base, storeSnapshot, beginRead, readSnapshot } = await seed();
  const g = gate();
  io.failRead = true;
  io.holdRm = { entered: g.entered, resume: g.resume };
  const lookup = readSnapshot(SHARE);
  await g.reached;
  const replacement = storeSnapshot({ ...base, version: 3, fetchedAt: "2099-01-01T00:00:00.000Z" }, beginRead());
  // Time for an unordered store to land before the cleanup runs.
  await new Promise((resolve) => setTimeout(resolve, 50));
  g.release();
  await Promise.all([lookup, replacement]);
  expect((await readSnapshot(SHARE))?.version).toBe(3);
});

it("a refusal is told to every watching panel, with the link and its message", async () => {
  const { clearSnapshot, watchRefusals } = await seed();
  const seen: unknown[] = [];
  const off = new AbortController();
  watchRefusals((event) => seen.push(event), off.signal);
  watchRefusals(() => {
    throw new Error("one failing listener");
  }, off.signal);
  await clearSnapshot(SHARE, EXPIRED);
  expect(seen).toEqual([{ link: SHARE, message: EXPIRED }]);
  off.abort();
  await clearSnapshot(SHARE, EXPIRED);
  expect(seen).toHaveLength(1);
});

it("a corrupt file is removed and a later store replaces it", async () => {
  const { base, storeSnapshot, beginRead, readSnapshot } = await seed();
  const [name] = await readdir(dir());
  await writeFile(join(dir(), name), "{broken");
  expect(await readSnapshot(SHARE)).toBeNull();
  expect(await readdir(dir())).toEqual([]);
  await storeSnapshot({ ...base, version: 4, fetchedAt: "2099-01-01T00:00:00.000Z" }, beginRead());
  expect((await readSnapshot(SHARE))?.version).toBe(4);
});
