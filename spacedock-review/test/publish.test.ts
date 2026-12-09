// Publishing and revising over the service's API, against a local mock Review server (test/mock-review.ts).
// XDG_STATE_HOME is a temp folder; nothing reaches a real service. Every credential here is made up.
import { chmod, lstat, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialPath } from "../server/credential";
import { listHome } from "../server/home";
import { publishMarkdown, PUBLISH_TIMING, readPublishRecords } from "../server/publish";
import { ReviewError } from "../server/relay";
import { tempState } from "./helpers";
import { MOCK_ORIGIN as ORIGIN, MockReview } from "./mock-review";

const VALID = { deviceId: `dev_${"a".repeat(26)}`, secret: `sec_${"b".repeat(51)}a` };
const timing = { ...PUBLISH_TIMING };

let state: Awaited<ReturnType<typeof tempState>>;
let mock: MockReview;
let doc: string;
let output: string[];

async function placeCredential(bound = true) {
  const dir = join(state.dir, "subspace", "relay");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  await writeFile(credentialPath(ORIGIN), JSON.stringify(VALID), { mode: 0o600 });
  if (bound) mock.bound.set(VALID.deviceId, "demo@example.com");
}

beforeEach(async () => {
  state = await tempState();
  mock = new MockReview();
  await mock.start();
  PUBLISH_TIMING.retryMs = 1;
  doc = join(state.dir, "work", "release-plan.md");
  await mkdir(join(state.dir, "work"), { recursive: true });
  await writeFile(doc, "# Ship the release?\n\nPlan text.\n");
  output = [];
  const record = (...args: unknown[]) => output.push(args.map(String).join(" "));
  for (const level of ["log", "warn", "error", "info", "debug", "trace"] as const) {
    vi.spyOn(console, level).mockImplementation(record);
  }
});
afterEach(async () => {
  Object.assign(PUBLISH_TIMING, timing);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await mock.stop();
  await state.cleanup();
});

const publishes = () => mock.calls("POST /api/briefing");
const revises = () => mock.calls("POST /api/room/:id/briefing");
const txnFiles = async () => readdir(join(state.dir, "paseo-spacedock-review", "publishing")).catch(() => []);

describe("what may be published", () => {
  it.each([
    ["plan.md", "Give the file as an absolute path."],
    ["/tmp/plan.txt", "Only Markdown files can be published."],
  ])("refuses %j before any request", async (path, message) => {
    await placeCredential();
    await expect(publishMarkdown(path, undefined, ORIGIN)).rejects.toThrow(message);
    expect(mock.requests).toEqual([]);
  });

  it("refuses a missing file, a symlink, a dot-named file and the private state folders", async () => {
    await placeCredential();
    await expect(publishMarkdown(join(state.dir, "missing.md"), undefined, ORIGIN)).rejects.toThrow(/^No such file: /);
    const link = join(state.dir, "work", "link.md");
    await symlink(doc, link);
    await expect(publishMarkdown(link, undefined, ORIGIN)).rejects.toThrow(/symbolic link/);
    const hidden = join(state.dir, "work", ".notes.md");
    await writeFile(hidden, "x");
    await expect(publishMarkdown(hidden, undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    const inState = join(state.dir, "subspace", "relay", "x.md");
    await writeFile(inState, "x");
    await expect(publishMarkdown(inState, undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    expect(mock.requests).toEqual([]);
  });

  it("publishes from a checkout inside a dot folder (such as .worktrees)", async () => {
    await placeCredential();
    const nested = join(state.dir, "work", ".worktrees", "branch", "plan.md");
    await mkdir(join(nested, ".."), { recursive: true });
    await writeFile(nested, "# Plan\n");
    await expect(publishMarkdown(nested, undefined, ORIGIN)).resolves.toMatchObject({ version: 1 });
  });
});

describe("only a bound credential publishes; never anonymously", () => {
  it("with no credential, says to pair and sends nothing", async () => {
    const error = await publishMarkdown(doc, undefined, ORIGIN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewError);
    expect((error as Error).message).toMatch(/not paired with review\.example/);
    expect(mock.requests).toEqual([]);
  });

  it("with an unbound credential, checks the binding and sends no upload", async () => {
    await placeCredential(false);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/not paired/);
    expect(mock.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/device/binding"]);
  });
});

describe("publish, then revise the same file's live link", () => {
  it("publishes a v1 package, confirms it by readback, and records it", async () => {
    await placeCredential();
    const result = await publishMarkdown(doc, undefined, ORIGIN);
    expect(result).toMatchObject({ version: 1, revised: false });
    expect(result.shareUrl).toMatch(/^https:\/\/review\.example\/r\/[a-z2-7]{16}$/);
    expect(result.briefingId).toMatch(/^briefing:[0-9a-f]{32}$/);
    const [post] = publishes();
    expect(String(post.headers["idempotency-key"])).toMatch(/^pub_[0-9a-f]{64}$/);
    expect(post.headers["x-subspace-device"]).toBe(VALID.deviceId);
    const body = post.body.toString("utf8");
    expect(body).toContain('name="manifest"');
    expect(body).toContain('name="briefing"');
    expect(body).toContain('name="artifact:plan"; filename="release-plan.md"');
    // The question defaults to the document's first heading.
    expect(body).toContain('"question":"Ship the release?"');
    expect(mock.calls("GET /api/briefing/:id/acceptance")).toHaveLength(1);
    const [record] = await readPublishRecords();
    expect(record).toMatchObject({ origin: ORIGIN, path: doc, shareUrl: result.shareUrl, version: 1, documentName: "release-plan.md" });
    expect((await lstat(join(state.dir, "paseo-spacedock-review", "publishes.json"))).mode & 0o777).toBe(0o600);
    expect(await txnFiles()).toEqual([]);
  });

  it("the same path again is the next version of the same link", async () => {
    await placeCredential();
    const first = await publishMarkdown(doc, "Ship it?", ORIGIN);
    await writeFile(doc, "# Ship the release?\n\nRevised plan.\n");
    const second = await publishMarkdown(doc, "Ship it?", ORIGIN);
    expect(second).toMatchObject({ shareUrl: first.shareUrl, version: 2, revised: true });
    expect(publishes()).toHaveLength(1);
    const [revise] = revises();
    expect(revise.body.toString()).toContain(`name="baseBriefingId"\r\n\r\n${first.briefingId}\r\n`);
    const third = await publishMarkdown(doc, "Ship it?", ORIGIN);
    expect(third).toMatchObject({ shareUrl: first.shareUrl, version: 3 });
    expect((await readPublishRecords())[0]).toMatchObject({ version: 3, briefingId: third.briefingId });
  });

  it("another file gets its own link", async () => {
    await placeCredential();
    const other = join(state.dir, "work", "other.md");
    await writeFile(other, "# Other\n");
    const a = await publishMarkdown(doc, undefined, ORIGIN);
    const b = await publishMarkdown(other, undefined, ORIGIN);
    expect(b.shareUrl).not.toBe(a.shareUrl);
    expect(b.version).toBe(1);
  });

  it.each([
    ["revoked", "revoked" as const],
    ["expired", "expired" as const],
  ])("a %s link is published anew", async (_name, gone) => {
    await placeCredential();
    const first = await publishMarkdown(doc, undefined, ORIGIN);
    for (const room of mock.rooms.values()) room.gone = gone;
    const again = await publishMarkdown(doc, undefined, ORIGIN);
    expect(again.shareUrl).not.toBe(first.shareUrl);
    expect(again).toMatchObject({ version: 1, revised: false });
    expect((await readPublishRecords()).filter((r) => r.path === doc)).toHaveLength(1);
  });

  it("409 STALE_BASE is reported and nothing is overwritten", async () => {
    await placeCredential();
    const first = await publishMarkdown(doc, undefined, ORIGIN);
    // Someone else sent a newer version to the same Room.
    const room = [...mock.rooms.values()][0];
    room.versions.push({ briefingId: `briefing:${"f".repeat(32)}`, manifest: {} });
    await writeFile(doc, "# Changed\n");
    const error = await publishMarkdown(doc, undefined, ORIGIN).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/has a newer version \(version 2\).*nothing was overwritten/);
    expect(room.versions).toHaveLength(2);
    expect((await readPublishRecords())[0]).toMatchObject({ briefingId: first.briefingId, version: 1 });
    expect(publishes()).toHaveLength(1);
    expect(await txnFiles()).toEqual([]);
  });
});

describe("an uncertain send is retried only with the same bytes and key", () => {
  it("retries a busy service with identical bytes and key", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", (_r, n) => (n < 3 ? { status: 503, body: { error: "writes are paused; try again shortly" } } : undefined));
    await publishMarkdown(doc, undefined, ORIGIN);
    const sent = publishes();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((r) => r.body.toString("base64"))).size).toBe(1);
    expect(new Set(sent.map((r) => String(r.headers["idempotency-key"])))).toHaveProperty("size", 1);
  });

  it("an answer lost after the service accepted: the next call resends the saved request, so one Room only", async () => {
    await placeCredential();
    mock.lose.set("POST /api/briefing", 3);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Not sure the upload reached/);
    expect(await txnFiles()).toHaveLength(2);
    const result = await publishMarkdown(doc, undefined, ORIGIN);
    expect(mock.rooms.size).toBe(1);
    expect(result.version).toBe(1);
    const sent = publishes();
    expect(new Set(sent.map((r) => r.body.toString("base64"))).size).toBe(1);
    expect(await txnFiles()).toEqual([]);
  });

  it("if the file changed after a lost answer, the accepted one is found and the change sent as its next version", async () => {
    await placeCredential();
    mock.lose.set("POST /api/briefing", 3);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Not sure/);
    await writeFile(doc, "# Ship the release?\n\nEdited meanwhile.\n");
    const result = await publishMarkdown(doc, undefined, ORIGIN);
    expect(mock.rooms.size).toBe(1);
    expect(result).toMatchObject({ version: 2, revised: true });
  });
});

describe("refusals and hygiene", () => {
  it("a device credential in the content is refused without echoing it", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", () => ({ status: 422, body: { code: "device_secret_in_content", error: `found ${VALID.secret}` } }));
    const error = await publishMarkdown(doc, undefined, ORIGIN).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/contains this computer's device credential/);
    expect((error as Error).message).not.toContain(VALID.secret);
  });

  it("a refusal's text is redacted, and nothing is printed", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", () => ({ status: 400, body: { error: `bad ${VALID.secret}` } }));
    const error = await publishMarkdown(doc, undefined, ORIGIN).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/refused the upload \(400\)/);
    expect((error as Error).message).not.toContain(VALID.secret);
    expect(output).toEqual([]);
  });
});

describe("Home lists the plugin's own publishes", () => {
  it("shows the published file with its title and path after a refresh", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    const home = await listHome();
    const row = home.rows.find((r) => r.shareUrl === shareUrl);
    expect(row).toMatchObject({ source: "published", title: "Ship the release?", documentName: "release-plan.md", localPath: doc });
    expect(home.listError).toBeNull();
  });

  it("lists them from the plugin's records even when the service listing fails", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    mock.on("GET /api/briefings", () => ({ status: 503, body: { error: "unavailable" } }));
    const home = await listHome();
    expect(home.rows.map((r) => r.shareUrl)).toContain(shareUrl);
    expect(home.listError).not.toBeNull();
  });
});
