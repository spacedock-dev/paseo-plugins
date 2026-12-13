import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, roomCookie, SHARE, tempState } from "./helpers";

const io = vi.hoisted(() => ({
  holdRemove: false,
  entered: () => {},
  resume: Promise.resolve(),
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rm: async (...args: Parameters<typeof fs.rm>) => {
      if (io.holdRemove && String(args[0]).includes("/snapshots/") && String(args[0]).endsWith(".json")) {
        io.holdRemove = false;
        io.entered();
        await io.resume;
      }
      return fs.rm(...args);
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      const done = await fs.rename(...args);
      if (io.holdRemove && String(args[1]).endsWith(".bad")) {
        io.holdRemove = false;
        io.entered();
        await io.resume;
      }
      return done;
    },
  };
});

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => { state = await tempState(); });
afterEach(() => state.cleanup());

it("corrupt-file cleanup cannot delete a newer atomic replacement", async () => {
  mockFetch(() => json(enterAnswer(), { cookies: [roomCookie()] }));
  const { openReview } = await import("../server/relay");
  const { beginRead, readSnapshot, storeSnapshot } = await import("../server/snapshot-cache");
  const initial = await openReview(SHARE);
  const { identityOf } = await import("../server/relay");
  const owner = (await identityOf(SHARE)).owner;
  await storeSnapshot(initial, beginRead(), owner);
  const dir = join(state.dir, "paseo-spacedock-review", "snapshots");
  const [name] = await readdir(dir);
  await writeFile(join(dir, name), "{broken");
  let release!: () => void;
  io.resume = new Promise<void>((resolve) => { release = resolve; });
  const entered = new Promise<void>((resolve) => { io.entered = resolve; });
  io.holdRemove = true;
  const cleanup = readSnapshot(SHARE);
  await entered;
  try {
    await storeSnapshot({ ...initial, version: 3 }, beginRead(), owner);
    expect((await readSnapshot(SHARE))?.version).toBe(3);
  } finally {
    release();
    await cleanup;
  }
  expect((await readSnapshot(SHARE))?.version).toBe(3);
});
