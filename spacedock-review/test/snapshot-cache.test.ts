import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewSnapshot } from "../shared/review";
import { enterAnswer, json, mockFetch, roomCookie, SHARE, tempState, writeCredential, ORIGIN } from "./helpers";

type Handler = (input: never, ctx?: never) => unknown;

/** The plugin's server side, loaded fresh (as after a daemon restart), with its handlers by RPC name. */
async function boot() {
  vi.resetModules();
  const handlers = new Map<string, Handler>();
  const { default: contribute } = await import("../index.server");
  contribute({
    handle: (rpc: { name: string }, fn: Handler) => handlers.set(rpc.name, fn),
    addHook: () => undefined,
  } as never);
  const call = <T,>(name: string, input: unknown) => handlers.get(name)!(input as never) as Promise<T>;
  return {
    open: (shareUrl = SHARE) => call<ReviewSnapshot>("review.open", { shareUrl }),
    cached: (shareUrl = SHARE) => call<{ cached: boolean; snapshot: ReviewSnapshot | null }>("review.cached", { shareUrl }),
  };
}

const SECRETS = { cookie: "cookie-SENTINEL-1", csrf: "csrf-SENTINEL-1" };
const room = (read: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  json(enterAnswer({ csrfToken: SECRETS.csrf, ...over }, read), { cookies: [roomCookie(SECRETS.cookie)] });

const png = Buffer.from("png-bytes").toString("base64");
const withImage = { images: [{ artifactId: "a", uri: "x.png", mediaType: "image/png", width: 3, height: 3, bytes: png }] };

let state: Awaited<ReturnType<typeof tempState>>;
const dirOf = () => join(state.dir, "paseo-spacedock-review", "snapshots");
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await state.cleanup();
});

describe("stored snapshot per link", () => {
  it("serves the last open with no request, also in a new process", async () => {
    mockFetch(() => room({ version: 1, ...withImage }));
    await (await boot()).open();
    const calls = mockFetch(() => {
      throw new Error("network held");
    });
    const reborn = await boot();
    const hit = await reborn.cached();
    expect(calls).toHaveLength(0);
    expect(hit.cached).toBe(true);
    expect(hit.snapshot?.version).toBe(1);
    expect(hit.snapshot?.document).toContain("Do it.");
    expect(hit.snapshot?.images?.[0]?.bytes).toBe(png);
  });

  it("answers a miss for a link never opened", async () => {
    const hit = await (await boot()).cached();
    expect(hit).toEqual({ cached: false, snapshot: null });
  });

  it("writes one 0600 file holding no cookie, CSRF, secret, handoff or draft scope", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_SENTINEL", secret: "sec_SENTINEL" });
    mockFetch((call) => {
      if (call.url.includes("/api/")) return json({ results: [] });
      return room({ draftScope: { room: "ROOM-SENTINEL", session: "SESS-SENTINEL", principal: "P-SENTINEL", kind: "k" } }, {
        handoff: "HANDOFF-SENTINEL",
        draftScope: { room: "ROOM-SENTINEL" },
      });
    });
    await (await boot()).open();
    const files = await readdir(dirOf());
    expect(files.filter((n) => n.endsWith(".json"))).toHaveLength(1);
    expect(files.filter((n) => n.endsWith(".tmp"))).toHaveLength(0);
    const file = join(dirOf(), files[0]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    for (const secret of [SECRETS.cookie, SECRETS.csrf, "sec_SENTINEL", "dev_SENTINEL", "HANDOFF-SENTINEL", "ROOM-SENTINEL", "SESS-SENTINEL", "P-SENTINEL", "draftScope", "relay_room_session"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("never stores a decide link", async () => {
    await writeCredential(state.dir, ORIGIN);
    mockFetch((call) => (call.url.includes("/api/") ? json({ results: [] }) : room()));
    const fresh = await (await boot()).open();
    expect(fresh.decideUrl).not.toBeNull();
    expect((await (await boot()).cached()).snapshot?.decideUrl).toBeNull();
  });
});

describe("corrupt files", () => {
  const seed = async () => {
    mockFetch(() => room());
    const app = await boot();
    await app.open();
    const [name] = await readdir(dirOf());
    return { app, file: join(dirOf(), name) };
  };

  it.each([
    ["malformed JSON", "{nope"],
    ["a missing field", JSON.stringify({ format: 1, link: SHARE, owner: "guest", snapshot: { shareUrl: SHARE } })],
    ["another link's snapshot", ""],
  ])("ignores %s, removes it and replaces it on the next open", async (_name, content) => {
    const { app, file } = await seed();
    const good = JSON.parse(await readFile(file, "utf8"));
    const body = content || JSON.stringify({ ...good, snapshot: { ...good.snapshot, shareUrl: `${ORIGIN}/r/other` } });
    await writeFile(file, body);
    expect((await app.cached()).snapshot).toBeNull();
    await expect(stat(file)).rejects.toThrow();
    mockFetch(() => room({ version: 3 }));
    await app.open();
    expect((await app.cached()).snapshot?.version).toBe(3);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("treats an unreadable entry as a miss and still opens", async () => {
    const { app, file } = await seed();
    await chmod(file, 0o000);
    const hit = await app.cached();
    // As root a 000 file still reads; either way the open is not blocked.
    expect([null, 2]).toContain(hit.snapshot?.version ?? null);
    mockFetch(() => room({ version: 4 }));
    expect((await app.open()).version).toBe(4);
  });
});

describe("a refused reload", () => {
  it.each([
    [410, "briefing has expired"],
    [403, "briefing is revoked"],
    [403, "room is disabled"],
  ])("clears the stored snapshot on %s %s, also after a restart", async (status, error) => {
    mockFetch(() => room());
    await (await boot()).open();
    mockFetch(() => json({ error }, { status }));
    const app = await boot();
    await expect(app.open()).rejects.toThrow();
    expect((await app.cached()).snapshot).toBeNull();
    expect((await (await boot()).cached()).snapshot).toBeNull();
  });

  it.each([[503, { error: "briefing has expired" }], [410, { error: "something else" }], [429, {}]])(
    "keeps the stored snapshot on %s %j",
    async (status, body) => {
      mockFetch(() => room());
      await (await boot()).open();
      mockFetch(() => json(body, { status }));
      const app = await boot();
      await expect(app.open()).rejects.toThrow();
      expect((await app.cached()).snapshot?.version).toBe(2);
    },
  );

  it("keeps it when the reload cannot connect", async () => {
    mockFetch(() => room());
    await (await boot()).open();
    mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    const app = await boot();
    await expect(app.open()).rejects.toThrow();
    expect((await app.cached()).snapshot).not.toBeNull();
  });

  it("does not let a read that began before the refusal write the entry back", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let n = 0;
    mockFetch(async () => {
      n += 1;
      if (n === 1) {
        await held;
        return room({ version: 5 });
      }
      return json({ error: "briefing has expired" }, { status: 410 });
    });
    const app = await boot();
    const slow = app.open();
    await expect(app.open()).rejects.toThrow();
    release();
    await slow;
    expect((await app.cached()).snapshot).toBeNull();
  });
});

describe("whose snapshot it is", () => {
  it("shows nothing of the old account after unpairing or pairing another", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_OLD", secret: "sec_OLD" });
    mockFetch((call) =>
      call.url.includes("/api/") ? json({ results: [] }) : room({ question: "Private question" }),
    );
    const app = await boot();
    await app.open();
    expect((await app.cached()).snapshot?.question).toBe("Private question");
    // Another account pairs on this computer.
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_NEW", secret: "sec_NEW" });
    expect(await app.cached()).toEqual({ cached: false, snapshot: null });
    // Unpaired: the guest does not see the device's snapshot either.
    const { rm } = await import("node:fs/promises");
    await rm(join(state.dir, "subspace"), { recursive: true });
    expect(await app.cached()).toEqual({ cached: false, snapshot: null });
    // The original identity again is a hit.
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_OLD", secret: "sec_OLD" });
    expect((await app.cached()).snapshot?.question).toBe("Private question");
  });

  it("is a miss when the link's server is no longer paired", async () => {
    const other = "https://review.example.test";
    await writeCredential(state.dir, other);
    mockFetch((call) => (call.url.includes("/api/") ? json({ results: [] }) : room()));
    const link = `${other}/r/share_TWO`;
    const app = await boot();
    await app.open(link);
    expect((await app.cached(link)).cached).toBe(true);
    const { rm } = await import("node:fs/promises");
    await rm(join(state.dir, "subspace"), { recursive: true });
    expect((await app.cached(link)).cached).toBe(false);
  });
});

describe("limits and order", () => {
  it("does not let an older read replace a newer stored one", async () => {
    mockFetch(() => room());
    const base = await (await boot()).open();
    const { storeSnapshot, readSnapshot, beginRead } = await import("../server/snapshot-cache");
    const newer = { ...base, version: 3, fetchedAt: "2026-12-13T10:00:02.000Z" };
    const older = { ...base, version: 2, fetchedAt: "2026-12-13T10:00:01.000Z" };
    const owner = (await (await import("../server/relay")).identityOf(SHARE)).owner;
    await storeSnapshot(newer, beginRead(), owner);
    await storeSnapshot(older, beginRead(), owner);
    expect((await readSnapshot(SHARE))?.version).toBe(3);
  });

  it("keeps at most the allowed number of links, dropping the oldest", async () => {
    const { storeSnapshot, readSnapshot, beginRead, CACHE_MAX_ENTRIES } = await import("../server/snapshot-cache");
    mockFetch(() => room());
    const base = await (await boot()).open();
    await mkdir(dirOf(), { recursive: true });
    for (let i = 0; i < CACHE_MAX_ENTRIES + 1; i += 1) {
      const link = `${ORIGIN}/r/link_${i}`;
      await storeSnapshot({ ...base, shareUrl: link }, beginRead(), "owner");
      await new Promise((r) => setTimeout(r, 5));
    }
    const files = (await readdir(dirOf())).filter((n) => n.endsWith(".json"));
    expect(files).toHaveLength(CACHE_MAX_ENTRIES);
    expect(await readSnapshot(`${ORIGIN}/r/link_0`, "owner")).toBeNull();
    expect(await readSnapshot(`${ORIGIN}/r/link_${CACHE_MAX_ENTRIES}`, "owner")).not.toBeNull();
  });
});

describe("the read tool", () => {
  it("always reads fresh: a stored v1 does not answer when Review has v2", async () => {
    mockFetch(() => room({ version: 1 }));
    await (await boot()).open();
    mockFetch(() => room({ version: 2 }));
    vi.resetModules();
    const { openReview } = await import("../server/relay");
    expect((await openReview(SHARE)).version).toBe(2);
    mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(openReview(SHARE)).rejects.toThrow();
  });
});
