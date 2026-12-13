import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewSnapshot } from "../shared/review";
import { json, mockFetch, ORIGIN, rrDir, tempState, writeCredential } from "./helpers";

async function load() {
  vi.resetModules();
  return import("../server/home");
}

const url = (id: string) => `${ORIGIN}/r/${id}`;
const VALID = { deviceId: `dev_${"a".repeat(26)}`, secret: `sec_${"b".repeat(51)}a` };
const FUTURE = "2099-01-01T00:00:00Z";
const PAST = "2001-01-01T00:00:00Z";

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  await state.cleanup();
});

async function writeSource(name: string, record: unknown) {
  const dir = join(rrDir(state.dir), "continuity", "sources");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), typeof record === "string" ? record : JSON.stringify(record));
}

async function writeOpened(list: unknown) {
  const dir = join(state.dir, "paseo-spacedock-review");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "opened.json"), typeof list === "string" ? list : JSON.stringify(list));
}

const snapshotB64 = (briefing: unknown) => Buffer.from(JSON.stringify({ briefing })).toString("base64");

/** Local rr records and opened reviews shared by most tests. */
async function seedLocal() {
  // Published here and listed by the device; the snapshot carries the question.
  await writeSource("one.json", {
    path: "/home/u/plan.md",
    accepted: { shareUrl: url("one"), expiresAt: FUTURE, manifest: { files: [{ uri: "plan.md" }] } },
    snapshot: snapshotB64({ question: "  Ship the plan?  ", artifacts: [{ uri: "ignored.md" }] }),
  });
  // Published here a moment ago; the device listing has not caught up.
  await writeSource("lag.json", {
    shareUrl: url("lag"),
    path: "/home/u/new.md",
    snapshot: snapshotB64({ question: "Fresh?", artifacts: [{ uri: "new.md" }] }),
  });
  // A snapshot in another format keeps what the record says.
  await writeSource("odd.json", { accepted: { shareUrl: url("odd") }, snapshot: "%%%not-base64-json" });
  // Skipped: malformed, not a share link, not .json.
  await writeSource("broken.json", "{not json");
  await writeSource("evil.json", { accepted: { shareUrl: "https://evil.example/x/1" } });
  await writeSource("note.txt", { accepted: { shareUrl: url("txt") } });
  await writeOpened([
    { shareUrl: url("opened"), title: "Someone else's", documentName: "theirs.md", openedAt: "2026-12-03T00:00:00Z" },
    { shareUrl: url("one"), title: "Old title", documentName: "old.md", openedAt: "2026-12-04T00:00:00Z" },
    { shareUrl: "not a link", title: "x", documentName: null, openedAt: "2026-12-05T00:00:00Z" },
    null,
  ]);
}

const listing = () =>
  json({
    briefings: [
      { shareUrl: url("one"), createdAt: "2026-12-02T00:00:00Z", expiresAt: FUTURE, revokedAt: null },
      { shareUrl: url("revoked"), createdAt: "2026-12-01T00:00:00Z", revokedAt: "2026-12-01T05:00:00Z" },
      { shareUrl: url("expired"), createdAt: "2026-11-30T00:00:00Z", expiresAt: PAST },
      { shareUrl: "https://evil.example/x/2", createdAt: "2026-12-09T00:00:00Z" },
      { createdAt: "2026-12-09T00:00:00Z" },
      { shareUrl: url("odd"), createdAt: "2026-11-01T00:00:00Z" },
    ],
  });

describe("listHome", () => {
  it("merges the device listing, rr's records and opened reviews, newest first", async () => {
    await writeCredential(state.dir, ORIGIN, VALID);
    await chmod(rrDir(state.dir), 0o700);
    await chmod(join(rrDir(state.dir), "https%3A%2F%2Freview.spacedock.md.json"), 0o600);
    await seedLocal();
    const { listHome } = await load();
    const calls = mockFetch((call) => (call.url.endsWith("/api/device/binding") ? json({ bound: true }) : listing()));
    const list = await listHome();

    // The binding check (paired means bound to an account), then the device's listing.
    expect(calls.map((c) => c.url).sort()).toEqual([`${ORIGIN}/api/briefings`, `${ORIGIN}/api/device/binding`]);
    const listCall = calls.find((c) => c.url.endsWith("/api/briefings"))!;
    expect(listCall.headers.authorization).toBe(`Bearer ${VALID.secret}`);
    expect(listCall.headers["x-subspace-device"]).toBe(VALID.deviceId);
    expect(list.paired).toEqual([ORIGIN]);
    expect(list.listError).toBeNull();
    expect(list.rows.map((r) => [r.shareUrl.slice(ORIGIN.length + 3), r.source, r.state])).toEqual([
      ["opened", "opened", "active"],
      ["one", "published", "active"],
      ["revoked", "published", "revoked"],
      ["expired", "published", "expired"],
      ["odd", "published", "active"],
      ["lag", "published", "active"],
    ]);
    const by = Object.fromEntries(list.rows.map((r) => [r.shareUrl, r]));
    expect(by[url("one")]).toEqual({
      shareUrl: url("one"),
      title: "Ship the plan?",
      documentName: "plan.md",
      localPath: "/home/u/plan.md",
      source: "published",
      createdAt: "2026-12-02T00:00:00Z",
      expiresAt: FUTURE,
      revokedAt: null,
      openedAt: "2026-12-04T00:00:00Z",
      state: "active",
    });
    expect(by[url("lag")]).toMatchObject({ title: "Fresh?", documentName: "new.md", localPath: "/home/u/new.md" });
    expect(by[url("odd")]).toMatchObject({ title: null, documentName: null, localPath: null });
    expect(by[url("opened")]).toMatchObject({ title: "Someone else's", documentName: "theirs.md", localPath: null });
    expect(by[url("revoked")]).toMatchObject({ title: null, revokedAt: "2026-12-01T05:00:00Z" });
  });

  it("marks a local record expired from its own expiry", async () => {
    await writeSource("old.json", { accepted: { shareUrl: url("old"), expiresAt: PAST } });
    const { listHome } = await load();
    mockFetch(() => json({}));
    expect((await listHome()).rows).toMatchObject([{ shareUrl: url("old"), state: "expired" }]);
  });

  it("lists local rows without fetching when rr is not paired", async () => {
    await seedLocal();
    const { listHome } = await load();
    const calls = mockFetch(() => listing());
    const list = await listHome();
    expect(calls).toHaveLength(0);
    expect(list.paired).toEqual([]);
    expect(list.listError).toBeNull();
    // Without the listing's createdAt, a published row sorts by when it was opened here.
    expect(list.rows.map((r) => r.shareUrl)).toEqual([url("one"), url("opened"), url("lag"), url("odd")]);
  });

  it("returns an empty list on a fresh computer", async () => {
    const { listHome } = await load();
    mockFetch(() => listing());
    expect(await listHome()).toMatchObject({ rows: [], paired: [], listError: null });
  });

  it("sets listError when the listing request fails, and keeps the local rows", async () => {
    await writeCredential(state.dir, ORIGIN);
    await seedLocal();
    const { listHome } = await load();
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    const list = await listHome();
    expect(list.listError).toBe(`Could not list the reviews on ${ORIGIN}.`);
    expect(list.rows.map((r) => r.shareUrl)).toEqual([url("one"), url("opened"), url("lag"), url("odd")]);
    expect(list.rows.find((r) => r.shareUrl === url("one"))?.createdAt).toBeNull();
  });

  it("sets listError for a non-2xx listing", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { listHome } = await load();
    mockFetch(() => json({ error: "device unknown" }, { status: 401 }));
    expect((await listHome()).listError).toBe(`${ORIGIN} answered 401.`);
  });

  it("sets listError for a listing whose briefings is not a list", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { listHome } = await load();
    mockFetch(() => json({ briefings: {} }));
    expect((await listHome()).listError).toBe(`Could not list the reviews on ${ORIGIN}.`);
  });

  // A 200 whose body is not JSON: the parse error can quote the body, and the body can echo the
  // Authorization value. Home gets one fixed text, and nothing of the credential crosses the RPC.
  const LONG = `sec_SYNTHETICBEARER${"d".repeat(34)}`;
  // Short enough that Node's parse error quotes the whole body, Authorization value and all.
  const SHORT = "sec_SYNTHETICBEARER";
  it.each([
    ["the bearer secret alone", SHORT, (auth: string) => auth.replace(/^Bearer /, "")],
    ["a cut-off JSON body", LONG, (auth: string) => `{"echo":"${auth}"`],
    ["a non-JSON body", LONG, (auth: string) => `echo ${auth}`],
    ["a JSON body of the wrong shape", LONG, (auth: string) => JSON.stringify({ briefings: { echo: auth } })],
  ])("a malformed 200 listing (%s) sets a fixed listError with no credential in it", async (_name, secret, body) => {
    const synthetic = { deviceId: `dev_${"c".repeat(26)}`, secret };
    await writeCredential(state.dir, ORIGIN, synthetic);
    const { listHome } = await load();
    const calls = mockFetch((call) =>
      call.url.endsWith("/api/briefings")
        ? new Response(body(String(call.headers.authorization)), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : json({ bound: true }),
    );
    const list = await listHome();
    expect(calls.find((c) => c.url.endsWith("/api/briefings"))?.headers.authorization).toBe(`Bearer ${synthetic.secret}`);
    expect(list.listError).toBe(`Could not list the reviews on ${ORIGIN}.`);
    const serialized = JSON.stringify(list);
    expect(serialized).not.toContain(synthetic.secret);
    expect(serialized).not.toContain("SYNTHETICBEARER");
    expect(serialized).not.toContain("Bearer");
  });

  it("skips a credential file that is not a credential", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1" });
    const { listHome } = await load();
    const calls = mockFetch(() => listing());
    const list = await listHome();
    expect(calls).toHaveLength(0);
    // Not a usable credential, so not paired: Home offers Pair this computer.
    expect(list.paired).toEqual([]);
    expect(list.listError).toBeNull();
  });

  it("a credential that is not bound to an account is not paired, though its links still count", async () => {
    await writeCredential(state.dir, ORIGIN, VALID);
    await chmod(rrDir(state.dir), 0o700);
    await chmod(join(rrDir(state.dir), "https%3A%2F%2Freview.spacedock.md.json"), 0o600);
    await writeSource("one.json", { accepted: { shareUrl: url("one"), expiresAt: FUTURE } });
    const { listHome } = await load();
    mockFetch((call) => (call.url.endsWith("/api/device/binding") ? json({ bound: false }) : json({ briefings: [] })));
    const list = await listHome();
    expect(list.paired).toEqual([]);
    expect(list.rows.map((r) => r.shareUrl)).toEqual([url("one")]);
  });

  it("ignores credential files for origins that are not https origins", async () => {
    await writeCredential(state.dir, "http://plain.example");
    await writeCredential(state.dir, "https://ok.example/path");
    const { listHome } = await load();
    mockFetch(() => listing());
    expect((await listHome()).paired).toEqual([]);
  });

  it("treats a malformed opened.json as empty", async () => {
    await writeOpened("{oops");
    const { listHome } = await load();
    mockFetch(() => json({}));
    expect((await listHome()).rows).toEqual([]);
    await writeOpened({ not: "a list" });
    expect((await listHome()).rows).toEqual([]);
  });
});

describe("recordOpened", () => {
  const snap = (id: string, question: string | null) =>
    ({ shareUrl: url(id), question, documentName: `${id}.md` }) as ReviewSnapshot;

  it("remembers opened reviews newest first, without duplicates, at most 50", async () => {
    const { listHome, recordOpened } = await load();
    mockFetch(() => json({}));
    await recordOpened(snap("a", "A?"));
    await recordOpened(snap("b", null));
    await recordOpened(snap("a", "A again?"));
    const file = join(state.dir, "paseo-spacedock-review", "opened.json");
    const saved = JSON.parse(await readFile(file, "utf8")) as Array<{ shareUrl: string; title: string | null }>;
    expect(saved.map((o) => [o.shareUrl, o.title])).toEqual([
      [url("a"), "A again?"],
      [url("b"), null],
    ]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await listHome()).rows.map((r) => [r.shareUrl, r.source, r.title])).toContainEqual([
      url("a"),
      "opened",
      "A again?",
    ]);

    for (let i = 0; i < 60; i += 1) await recordOpened(snap(`n${i}`, null));
    const many = JSON.parse(await readFile(file, "utf8")) as unknown[];
    expect(many).toHaveLength(50);
  });
});
