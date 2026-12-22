// Publishing and revising over the service's API, against a local mock Review server (test/mock-review.ts).
// XDG_STATE_HOME is a temp folder; nothing reaches a real service. Every credential here is made up.
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushCards, showReviewTool } from "../server/card-tool";
import { REVIEW_ORIGIN } from "../shared/review";
import { credentialPath } from "../server/credential";
import { listHome } from "../server/home";
import { processStart } from "../server/lock";
import { createMarkdown, publishMarkdown, PUBLISH_TIMING, readPublishRecords } from "../server/publish";
import { ReviewError } from "../server/relay";
import { tempState } from "./helpers";
import { MOCK_ORIGIN as ORIGIN, MockReview } from "./mock-review";

const VALID = { deviceId: `dev_${"a".repeat(26)}`, secret: `sec_${"b".repeat(51)}a` };
const timing = { ...PUBLISH_TIMING };

let state: Awaited<ReturnType<typeof tempState>>;
let mock: MockReview;
let doc: string;
/** The person's files: outside the state root, as in real use (the state root is never published). */
let work: string;
let output: string[];

async function placeCredential(bound = true, origin = ORIGIN) {
  const dir = join(state.dir, "subspace", "relay");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  await writeFile(credentialPath(origin), JSON.stringify(VALID), { mode: 0o600 });
  if (bound) mock.bound.set(VALID.deviceId, "demo@example.com");
}

beforeEach(async () => {
  state = await tempState();
  mock = new MockReview();
  await mock.start();
  PUBLISH_TIMING.retryMs = 1;
  work = await mkdtemp(join(tmpdir(), "sdr-work-"));
  doc = join(work, "release-plan.md");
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
  await rm(work, { recursive: true, force: true });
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
    const link = join(work, "link.md");
    await symlink(doc, link);
    await expect(publishMarkdown(link, undefined, ORIGIN)).rejects.toThrow(/symbolic link/);
    const hidden = join(work, ".notes.md");
    await writeFile(hidden, "x");
    await expect(publishMarkdown(hidden, undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    const inState = join(state.dir, "subspace", "relay", "x.md");
    await writeFile(inState, "x");
    await expect(publishMarkdown(inState, undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    expect(mock.requests).toEqual([]);
  });

  it("publishes from a checkout inside a dot folder (such as .worktrees)", async () => {
    await placeCredential();
    const nested = join(work, ".worktrees", "branch", "plan.md");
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

describe("an explicit first upload", () => {
  const create = (question?: string) => createMarkdown(doc, question, ORIGIN);

  it("creates once and will not replace a mapping even after expiry", async () => {
    await placeCredential();
    const first = await create();
    expect(first).toMatchObject({ version: 1, revised: false });
    await expect(create()).rejects.toThrow(/already has a review/);
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2030-01-01T00:00:00Z"));
    await expect(create()).rejects.toThrow(/already has a review/);
    await expect(publishMarkdown(doc, undefined, ORIGIN, first.shareUrl)).rejects.toThrow(/expired.*fresh file path/);
    expect(await readPublishRecords()).toMatchObject([{ shareUrl: first.shareUrl }]);
    expect(publishes()).toHaveLength(1);
    expect(revises()).toEqual([]);
  });

  it("only retries its own unchanged request, even if a revision is requested meanwhile", async () => {
    await placeCredential();
    mock.lose.set("POST /api/briefing", 3);
    await expect(create("First")).rejects.toThrow(/Not sure/);
    const shareUrl = [...mock.rooms.values()][0].shareUrl;
    await expect(publishMarkdown(doc, "First", ORIGIN, shareUrl)).rejects.toThrow(/Cannot verify/);
    await expect(create("Other")).rejects.toThrow(/unconfirmed/);
    expect(publishes()).toHaveLength(3);
    expect(await txnFiles()).toHaveLength(2);
    await expect(create("First")).resolves.toMatchObject({ shareUrl, version: 1 });
    expect(publishes()[3].body).toEqual(publishes()[0].body);
    expect(publishes()[3].headers["idempotency-key"]).toBe(publishes()[0].headers["idempotency-key"]);
    expect(revises()).toEqual([]);
    expect(await txnFiles()).toEqual([]);
  });

  it("does not adopt a pending manual publish", async () => {
    await placeCredential();
    mock.lose.set("POST /api/briefing", 3);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Not sure/);
    await expect(create()).rejects.toThrow(/unconfirmed/);
    expect(publishes()).toHaveLength(3);
    expect(await txnFiles()).toHaveLength(2);
  });
});

describe("a revision with an expected link", () => {
  beforeEach(() => {
    // The mock link expires in January 2027.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-16T00:00:00Z"));
  });

  it("routes the agent's first upload and pinned revision, and queues their exact receipts", async () => {
    await mock.stop();
    vi.unstubAllGlobals();
    mock = new MockReview(REVIEW_ORIGIN);
    await mock.start();
    await placeCredential(true, REVIEW_ORIGIN);
    const agent = { id: "review-delivery" };
    const show = (args: object) => showReviewTool.execute(showReviewTool.input.parse({ path: doc, ...args }), { agent } as never);
    const first = await show({ create: true });
    const shareUrl = [...mock.rooms.values()][0].shareUrl;
    expect(first).toMatchObject({ structuredContent: { shareUrl, published: true, revised: false, version: 1 } });
    expect(await show({ create: true })).toMatchObject({ isError: true });
    expect(await show({ expectedUrl: REVIEW_ORIGIN + "/r/aaaaaaaaaaaaaaaa" })).toMatchObject({ isError: true });
    await writeFile(doc, "# Updated");
    expect(await show({ expectedUrl: shareUrl })).toMatchObject({
      structuredContent: { shareUrl, published: true, revised: true, version: 2 },
    });
    const rows: unknown[] = [];
    await flushCards(agent.id, async row => { rows.push(row.data); });
    expect(rows).toMatchObject([
      { shareUrl, receipt: { revised: false, version: 1 } },
      { shareUrl, receipt: { revised: true, version: 2 } },
    ]);
    expect(publishes()).toHaveLength(1);
    expect(revises()).toHaveLength(1);
  });

  it("keeps an undocumented 202 pending and refuses a changed proof before retry", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", () => ({ status: 202, body: {} }));
    const create = () => createMarkdown(doc, undefined, ORIGIN);
    await expect(create()).rejects.toThrow(/Not sure/);
    const file = join(state.dir, "paseo-spacedock-review", "publishing", (await txnFiles()).find(n => n.endsWith(".json"))!);
    const saved = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...saved, proof: "invalid" }));
    await expect(create()).rejects.toThrow(/unconfirmed/);
    expect(publishes()).toHaveLength(1);
  });

  it("stops when a saved upload cannot be parsed", async () => {
    await placeCredential();
    const dir = join(state.dir, "paseo-spacedock-review", "publishing");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, "broken.json"), "{");
    await expect(createMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/unconfirmed/);
    expect(publishes()).toEqual([]);
  });

  it("does not replace a mapping that changed while the server answered", async () => {
    await placeCredential();
    const { shareUrl } = await createMarkdown(doc, undefined, ORIGIN);
    mock.on("POST /api/room/:id/briefing", async () => {
      await writeFile(join(state.dir, "paseo-spacedock-review", "publishes.json"), "[]");
      return undefined;
    });
    await expect(publishMarkdown(doc, undefined, ORIGIN, shareUrl)).rejects.toThrow(/record changed/);
    expect(await readPublishRecords()).toEqual([]);
    expect(await txnFiles()).toHaveLength(2);
  });

  it("reports uncertain delivery and stops before retrying if the draft changes after a 503", async () => {
    await placeCredential();
    const { shareUrl } = await createMarkdown(doc, undefined, ORIGIN);
    mock.on("POST /api/room/:id/briefing", async () => {
      await writeFile(doc, "# Edited");
      return { status: 503, body: {} };
    });
    const update = () => publishMarkdown(doc, undefined, ORIGIN, shareUrl);
    await expect(update()).rejects.toThrow(/Not sure.*\/review/);
    await expect(update()).rejects.toThrow(/unconfirmed.*\/review/);
    expect(revises()).toHaveLength(1);
    expect(await txnFiles()).toHaveLength(2);
  });

  it("requires the original file and exact link even for identical bytes", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    const copy = join(work, "copy.md");
    await writeFile(copy, await readFile(doc));
    await expect(publishMarkdown(copy, undefined, ORIGIN, shareUrl)).rejects.toThrow(/Cannot verify/);
    for (const wrong of ["", shareUrl + "#part", shareUrl + "?v=1", shareUrl.replace(ORIGIN, ORIGIN + ":65536")]) {
      await expect(publishMarkdown(doc, undefined, ORIGIN, wrong)).rejects.toThrow(/original share link/);
    }
    expect(publishes()).toHaveLength(1);
    expect(revises()).toEqual([]);
    expect(await txnFiles()).toEqual([]);
  });

  it("rechecks the mapping after pairing and before sending", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    mock.on("GET /api/device/binding", async () => {
      await writeFile(join(state.dir, "paseo-spacedock-review", "publishes.json"), "[]");
      return undefined;
    });
    await expect(publishMarkdown(doc, undefined, ORIGIN, shareUrl)).rejects.toThrow(/Cannot verify/);
    expect(revises()).toEqual([]);
    expect(publishes()).toHaveLength(1);
    expect(await txnFiles()).toEqual([]);
  });

  it("never replaces a revoked link with a new review", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    for (const room of mock.rooms.values()) room.gone = "revoked";
    await expect(publishMarkdown(doc, undefined, ORIGIN, shareUrl)).rejects.toThrow(/no longer available.*fresh file path/);
    expect(revises()).toHaveLength(1);
    expect(publishes()).toHaveLength(1);
    expect(await readPublishRecords()).toMatchObject([{ shareUrl, version: 1 }]);
  });

  it("reports the saved revision if the draft changes during the next pairing check", async () => {
    await placeCredential();
    const { shareUrl } = await createMarkdown(doc, undefined, ORIGIN);
    const update = () => publishMarkdown(doc, undefined, ORIGIN, shareUrl);
    mock.lose.set("POST /api/room/:id/briefing", 3);
    await expect(update()).rejects.toThrow(/Not sure/);
    const before = await txnFiles();
    mock.on("GET /api/device/binding", async () => {
      await writeFile(doc, "# Edited during pairing");
      return undefined;
    });
    await expect(update()).rejects.toThrow(/unconfirmed.*\/review/);
    expect(revises()).toHaveLength(3);
    expect(await txnFiles()).toEqual(before);
  });

  it("keeps an unconfirmed revision until the exact draft and question return", async () => {
    await placeCredential();
    const { shareUrl } = await publishMarkdown(doc, undefined, ORIGIN);
    const bytes = await readFile(doc);
    const update = (question = "First") => publishMarkdown(doc, question, ORIGIN, shareUrl);
    mock.lose.set("POST /api/room/:id/briefing", 3);
    await expect(update()).rejects.toThrow(/Not sure/);
    await expect(update("Second")).rejects.toThrow(/unconfirmed/);
    await writeFile(doc, "# Other");
    await expect(update()).rejects.toThrow(/unconfirmed/);
    expect(revises()).toHaveLength(3);
    expect(await txnFiles()).toHaveLength(2);
    await writeFile(doc, bytes);
    await expect(update()).resolves.toMatchObject({ shareUrl, version: 2, revised: true });
    expect(revises()[3].body).toEqual(revises()[0].body);
    expect(revises()[3].headers["idempotency-key"]).toBe(revises()[0].headers["idempotency-key"]);
    expect(await txnFiles()).toEqual([]);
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
    const other = join(work, "other.md");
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

describe("fix round 1", () => {
  const busy = { status: 503, body: { error: "writes are paused; try again shortly" } };

  it("two concurrent first sends of one file make one Room (versions 1 and 2), not two", async () => {
    await placeCredential();
    const results = await Promise.all([publishMarkdown(doc, undefined, ORIGIN), publishMarkdown(doc, undefined, ORIGIN)]);
    expect(mock.rooms.size).toBe(1);
    expect(results.map((r) => r.version).sort()).toEqual([1, 2]);
    expect(new Set(results.map((r) => r.shareUrl)).size).toBe(1);
  });

  it("concurrent sends of different files keep every record", async () => {
    await placeCredential();
    const files = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const file = join(work, `doc-${i}.md`);
        await writeFile(file, `# Doc ${i}\n`);
        return file;
      }),
    );
    await Promise.all(files.map((file) => publishMarkdown(file, undefined, ORIGIN)));
    expect((await readPublishRecords()).map((r) => r.path).sort()).toEqual(files.sort());
  });

  it("waits for another process publishing the same file, and says so when it does not finish", async () => {
    await placeCredential();
    PUBLISH_TIMING.lockWaitMs = 100;
    const key = `${ORIGIN}\u0000${await realpath(doc)}`;
    const dir = join(state.dir, "paseo-spacedock-review", "publishing");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(join(state.dir, "paseo-spacedock-review"), 0o700);
    const lock = join(dir, `file-${createHash("sha256").update(key).digest("hex").slice(0, 32)}.lock`);
    await mkdir(lock, { mode: 0o700 });
    await writeFile(join(lock, "owner"), JSON.stringify({ token: "other-daemon", pid: process.pid, start: await processStart(process.pid) }));
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Another Paseo on this computer is publishing this file/);
    expect(publishes()).toEqual([]);
  });

  it("a send left unsure is resent as saved, never replaced by a fresh publish, even after the file changed", async () => {
    await placeCredential();
    // The first three sends get no answer and do nothing: a readback would find nothing (404).
    mock.on("POST /api/briefing", (_r, n) => (n <= 3 ? busy : undefined));
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Not sure/);
    await writeFile(doc, "# Ship the release?\n\nChanged while unsure.\n");
    const result = await publishMarkdown(doc, undefined, ORIGIN);
    const sent = publishes();
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((r) => r.body.toString("base64"))).size).toBe(1);
    expect(new Set(sent.map((r) => String(r.headers["idempotency-key"])))).toHaveProperty("size", 1);
    expect(mock.rooms.size).toBe(1);
    expect(result).toMatchObject({ version: 2, revised: true });
  });

  it("a send left unsure is never resent under another device credential", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", () => busy);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/Not sure/);
    const other = { deviceId: `dev_${"c".repeat(25)}a`, secret: `sec_${"d".repeat(51)}a` };
    await writeFile(credentialPath(ORIGIN), JSON.stringify(other), { mode: 0o600 });
    mock.bound.set(other.deviceId, "demo@example.com");
    const before = publishes().length;
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/another device credential/);
    expect(publishes()).toHaveLength(before);
    expect(await txnFiles()).toHaveLength(2);
  });

  it("refuses anything in the state root, the credential under another name, and private folders", async () => {
    await placeCredential();
    const inRoot = join(state.dir, "notes", "plan.md");
    await mkdir(join(state.dir, "notes"), { recursive: true });
    await writeFile(inRoot, "# x\n");
    await expect(publishMarkdown(inRoot, undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    const alias = join(work, "alias.md");
    await link(credentialPath(ORIGIN), alias);
    await expect(publishMarkdown(alias, undefined, ORIGIN)).rejects.toThrow(/hard links/);
    for (const dir of [".ssh", ".aws", ".gnupg"]) {
      await mkdir(join(work, dir), { recursive: true });
      await writeFile(join(work, dir, "notes.md"), "# x\n");
      await expect(publishMarkdown(join(work, dir, "notes.md"), undefined, ORIGIN)).rejects.toThrow(/private or hidden/);
    }
    expect(mock.requests).toEqual([]);
  });

  it("a Retry-After too long for this call stops it with the upload kept; a call after the wait resends it", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", (_r, n) => (n === 1 ? { ...busy, headers: { "retry-after": "3600" } } : undefined));
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/asked to wait 3600 s/);
    expect(publishes()).toHaveLength(1);
    expect(await txnFiles()).toHaveLength(2);
    await passSavedWait();
    await publishMarkdown(doc, undefined, ORIGIN);
    const [first, second] = publishes();
    expect(second.body.equals(first.body)).toBe(true);
  });

  it("a short Retry-After is waited out in full before the resend", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", (_r, n) => (n === 1 ? { ...busy, headers: { "retry-after": "1" } } : undefined));
    await publishMarkdown(doc, undefined, ORIGIN);
    const [first, second] = publishes();
    expect(second.at - first.at).toBeGreaterThanOrEqual(990);
  });
});

/** Moves the saved upload's retry-not-before time into the past, as if the wait were over. */
async function passSavedWait() {
  const dir = join(state.dir, "paseo-spacedock-review", "publishing");
  const name = (await readdir(dir)).find((n) => n.endsWith(".json"))!;
  const txn = JSON.parse(await readFile(join(dir, name), "utf8")) as { notBefore?: number };
  expect(txn.notBefore).toBeGreaterThan(Date.now());
  await writeFile(join(dir, name), JSON.stringify({ ...txn, notBefore: Date.now() - 1 }));
}

describe("fix round 2", () => {
  const busy = { status: 503, body: { error: "writes are paused; try again shortly" } };

  it("refuses a file with another hard link, wherever it points", async () => {
    await placeCredential();
    await link(doc, join(work, "second-name.md"));
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/has other hard links/);
    expect(mock.requests).toEqual([]);
  });

  it("the service's wait is saved with the upload: calls before it ends send nothing, across restarts", async () => {
    await placeCredential();
    mock.on("POST /api/briefing", (_r, n) => (n === 1 ? { ...busy, headers: { "retry-after": "3600" } } : undefined));
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/asked to wait 3600 s/);
    // Later calls (each reads the saved upload from disk, as after a restart) are refused without a request.
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/asked to wait 3[56]\d\d s/);
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/asked to wait/);
    expect(publishes()).toHaveLength(1);
    await passSavedWait();
    expect(await publishMarkdown(doc, undefined, ORIGIN)).toMatchObject({ version: 1 });
    expect(publishes()).toHaveLength(2);
  });

  it("damaged publish records are reported and left as they are; nothing is sent", async () => {
    await placeCredential();
    const file = join(state.dir, "paseo-spacedock-review", "publishes.json");
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await chmod(dirname(file), 0o700);
    await writeFile(file, "[{\"shareUrl\": ", { mode: 0o600 });
    await expect(publishMarkdown(doc, undefined, ORIGIN)).rejects.toThrow(/publish records .* damaged, so nothing was changed/);
    expect(await readFile(file, "utf8")).toBe("[{\"shareUrl\": ");
    expect(mock.requests.filter((r) => r.method !== "GET")).toEqual([]);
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
