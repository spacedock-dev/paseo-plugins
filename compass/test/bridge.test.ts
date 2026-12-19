import { departureEvidence, type Panel } from "../shared/compass";
import { project, type Snapshot } from "../client/project";
import fs from "node:fs/promises";
import { nodeSignal } from "../server/request";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import { problem } from "../client/problems";
import contribute from "../index.server";
import { board, unchangedCopy, type Reply } from "./board";

// spacedock-dev/compass 89f45aee8b28d8a9d6f120f9621577b0010c9349
const source = readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url));
const examples = JSON.parse(source.toString());
const claude = examples[1].body;
const codex = examples[2].body;
const claudeProof = { expected_resume_id: claude.session.resume_id };
const storedCodex = examples[11].body;
const evidence = { departures: ["goal"], lines: [{ key: "goal", state: "departs", clause: "Keep the API" }] };
const checkedClaude = { status: 200, body: { ...claude, reading_job: null,
  drift_view: { ...claude.drift_view, ...evidence },
} };
const checkedCodex = { status: 200, body: { ...storedCodex,
  drift_view: { ...storedCodex.drift_view, ...evidence, stale: null, unsettled: false, unsettled_count: 0 },
} };
const claudeCheck = { evidence: departureEvidence(checkedClaude.body), revision: claude.session.annotation_revision, checked_at: claude.checked_at };
const codexCheck = { evidence: departureEvidence(checkedCodex.body), revision: storedCodex.session.annotation_revision, checked_at: storedCodex.checked_at };
const job = claude.reading_job;
const idle = { status: 200, body: { ...claude, reading_job: null } };
const target = { agentId: "a", workspaceId: "w" };
const clock = { time_zone: "Asia/Taipei", utc_offset_minutes: 480 };
const agent = (provider = "claude", sessionId: string | null = claude.session.resume_id, id = "a", workspaceId = "w") =>
  ({ id, workspaceId, provider, runtimeInfo: { sessionId } });
type Contract = { name: string; input: ZodType; output: ZodType; event: ZodType };
type Handler = (input: unknown, context: unknown) => unknown;

let home: string;
let fake: Awaited<ReturnType<typeof board>>;
let agents: ReturnType<typeof agent>[];
let read: Reply;
let action: Reply;
let check: Reply | undefined;
let health: Reply;
let turns: (event: { agent: typeof agents[number] }) => Promise<void>;
let unload: () => void;
const handlers = new Map<string, { contract: Contract; handler: Handler }>();
const removeHook = vi.fn();
function start() {
  removeHook.mockClear();
  handlers.clear();
  unload = contribute({
    handle(contract: Contract, handler: Handler) { handlers.set(contract.name, { contract, handler }); },
    addHook(_name: string, handler: typeof turns) { turns = handler; return removeHook; },
  } as unknown as PluginServerContext);
}
const paseo = { agents: {
  ref: (id: string) => ({ refresh: async () => ({ agent: agents.find(a => a.id === id) }) }),
  list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
} };
async function call(name = "panel", input: object = target) {
  const { contract, handler } = handlers.get(name)!;
  const result = await handler(contract.input.parse(input), { paseo });
  expect(contract.output.parse(result)).toEqual(result);
  return result as Record<string, unknown>;
}
async function bound() {
  const { binding, panel } = await call();
  return { ...target, binding, revision: 1, evidence: departureEvidence(panel as Panel) };
}
async function goalInput() {
  const { binding } = await call();
  return { ...target, binding, revision: 1 };
}
function posts() {
  return fake.requests.filter(r => r.method === "POST").map(r => [r.path, JSON.parse(r.raw)]);
}
async function publish(port: number, time: number) {
  const file = join(home, "empty-" + port);
  await writeFile(file, "");
  await utimes(file, time, time);
  // Only a hard link gets a state name. Never open a state file.
  await link(file, join(home, `compass-${port}.json`));
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bridge-"));
  vi.stubEnv("COMPASS_HOME", home);
  vi.stubEnv("PASEO_COMPASS_HOME", "");
  fake = await board();
  agents = [agent()];
  health = fake.answer("/api/health");
  read = examples[1];
  action = { status: 202, body: { ok: true, job, notice: job.notice } };
  check = undefined;
  fake.answer = path => path === "/api/health" ? health :
    path.startsWith("/api/paseo/checks") && check ? check : path.startsWith("/api/paseo/") ? read : action;
  start();
  await publish(fake.port, 10);
});

afterEach(async () => {
  unload();
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
  for (const req of fake.requests) {
    expect(req.local).toBe("127.0.0.1");
    const headers = req.headers.map(h => h.toLowerCase());
    expect(headers.filter(h => h === "host")).toHaveLength(1);
    expect(headers[headers.indexOf("host") + 1]).toBe("127.0.0.1:" + fake.port);
    expect(headers.join(" ")).not.toMatch(/sec-fetch|forwarded|via|x-real-ip|origin|transfer-encoding|cookie|authorization/);
    if (req.method === "POST") {
      expect(headers[headers.indexOf("content-length") + 1]).toBe(String(Buffer.byteLength(req.raw)));
      expect(headers).toContain("application/json");
    } else {
      expect(req.method).toBe("GET");
      expect(req.raw).toBe("");
      expect(req.path).not.toMatch(/refresh|observer_model|observe|all=/);
    }
  }
});

it("The reader gets the 15 pinned board answers, including the two forbidden query refusals", async () => {
  expect(createHash("sha256").update(source).digest("hex")).toBe("dbc3f655e609c00fbf9aaf3ea4c05dcdd0f21c1206a3307eb0fc81d6c6dae586");
  expect(examples).toHaveLength(15);
  for (const example of examples) {
    read = example;
    const query = new URL(example.path, fake.url).searchParams;
    const batch = query.has("session");
    agents = batch ? query.getAll("session").map((pair, i) => {
      const [provider, id] = pair.split(":");
      return agent(provider, id, String(i), "work" + i);
    }) : [agent(query.get("harness")!, query.get("sid"))];
    const result = batch ? await call("badges", {}) : await call();
    // Replay invalid-request without ever sending the forbidden flag.
    expect(fake.requests.at(-1)?.path).toBe(example.path.replace(/&(refresh|observer_model)=1$/, ""));
    if (example.status !== 200) expect(result).toEqual({ state: example.body.reason });
    else if (!batch) {
      const panel = structuredClone(example.body);
      if (panel.reading_job) {
        delete panel.keep_goal;
        expect(result).not.toHaveProperty("panel.keep_goal");
      }
      expect(result).toMatchObject({ state: "panel", panel, port: fake.port });
    } else expect(result).toEqual({ state: "badges", checks: example.body.checks.map(
      ({ session: _session, sid: _sid, ...check }: Record<string, unknown>, i: number) =>
        ({ ...check, agentId: String(i), workspaceId: "work" + i })) });
  }
});

it("The reader sees new quote fields and no admission material", async () => {
  read = { status: 200, body: { ...claude, entries_since: 3, event_token: "private",
    citations: [{ ...claude.citations[0], entry_id: "new", copy_receipt: "private" }] } };
  const result = await call();
  expect(result).toMatchObject({ panel: { entries_since: 3, citations: [{ entry_id: "new" }] } });
  expect(JSON.stringify(result)).not.toContain("private");
});
it.each(([
  [agent("other"), "unsupported-provider"], [agent("claude", null), "starting"],
  [agent("claude", "sid&all=1"), "invalid-request"], [agent("claude", "id", "a", "other"), "not-found"],
] as const).map(([snapshot, state]) => ({ snapshot, state })))("The reader sees $state before contacting Compass", async ({ snapshot, state }) => {
  agents = [snapshot];
  expect(await call()).toEqual({ state });
  expect(fake.requests).toHaveLength(0);
});
it("The reader cannot select a host, file, session, route, board or workspace through extra fields", async () => {
  for (const key of ["host", "port", "path", "sid", "harness", "provider", "model", "board", "compassHome", "receipt"]) {
    await expect(call("panel", { ...target, [key]: "other" })).rejects.toThrow();
  }
  await expect(call("badges", target)).rejects.toThrow();
  expect(fake.requests).toHaveLength(0);
});
it("The reader distinguishes a missing home from an empty home and ignores symlinks and directories", async () => {
  vi.stubEnv("PASEO_COMPASS_HOME", join(home, "other"));
  expect(await call()).toEqual({ state: "home-missing" });
  await mkdir(join(home, "other"));
  const name = `compass-${fake.port}.json`;
  await symlink(join(home, name), join(home, "other", name));
  await mkdir(join(home, "other", "compass-99999.json"));
  expect(await call()).toEqual({ state: "no-board" });
  expect(fake.requests).toHaveLength(0);
});
it("The reader follows the newest healthy board even when it needs an update", async () => {
  const newer = await board();
  await publish(newer.port, 11);
  for (const bad of [{ ok: false, port: newer.port }, { ok: true, port: fake.port }]) {
    newer.answer = () => ({ status: 200, body: { ...bad, version: "5.0.0" } });
    expect(await call()).toMatchObject({ port: fake.port });
  }
  for (const version of ["3.8.1", "3.8.0", "3.7.1", "3.8.999", "3.9.0-beta", "v3.9.0", undefined, "garbage"]) {
    newer.answer = () => ({ status: 200, body: { ok: true, port: newer.port, version } });
    expect(await call()).toEqual({ state: "update-compass" });
  }
  expect(newer.requests.every(r => r.path === "/api/health")).toBe(true);
});
it.each(([
  [403, null, "forbidden"], [404, null, "update-compass"], [200, {}, "update-compass"],
  [200, { contract_version: 1 }, "update-compass"], [409, { contract_version: 2 }, "update-plugin"],
  [503, null, "unavailable"], [429, null, "unavailable"], [418, { contract_version: 1 }, "unavailable"],
] as const).map(([status, body, state]) => ({ status, body, state })))(
  "The reader sees $state for a read with HTTP $status (case %#)", async ({ status, body, state }) => {
  read = { status, body };
  expect(await call()).toEqual({ state });
  expect(await call("badges", {})).toEqual({ state });
});
it("The reader gets only stored answers in batches of at most fifty", async () => {
  agents = Array.from({ length: 51 }, (_, i) => agent("claude", "id" + i, String(i)));
  agents.push(agent("other"), agent("codex", null));
  const answer = fake.answer;
  fake.answer = path => path.includes("checks?") ? { status: 200, body: { contract_version: 1,
    checks: new URL(path, fake.url).searchParams.getAll("session").map(session => ({ session, status: "unavailable" })) } } : answer(path);
  expect((await call("badges", {})).checks).toHaveLength(51);
  expect(fake.requests.slice(1).map(r => r.path.split("session=").length - 1)).toEqual([50, 1]);
  fake.answer = answer;
  agents = [agent("claude", "4a1c9e7d")];
  read = examples[8];
  expect(await call("badges", {})).toEqual({ state: "unavailable" });
});

it("The reader sends the consent token from the displayed route with a check", async () => {
  const token = "b".repeat(64);
  read = { status: 200, body: { ...idle.body, reading_route: { ...claude.reading_route, consent_token: token } } };
  expect((await call("press", await bound())).state).toBe("running");
  expect(posts()[0][1]).toHaveProperty("consent_token", token);
});

it("The reader can check progress without sending a token on an older board", async () => {
  const route = { ...claude.reading_route };
  delete route.consent_token;
  read = { status: 200, body: { ...idle.body, reading_route: route } };
  expect((await call("press", await bound())).state).toBe("running");
  expect(posts()[0][1]).not.toHaveProperty("consent_token");
});

it.each([[400, "page-outdated"], [409, "send-settings-changed"]] as const)(
  "The reader is asked to review What is sent after a %i %s refusal", async (status, reason) => {
    action = { status, body: { reason } };
    const result = await call("press", await bound());
    expect(result.state).toBe("changed");
    expect(problem(String(result.state)).next).toBe("When the panel reloads, review What is sent before pressing Check progress again.");
    expect(posts()).toHaveLength(1);
  },
);

it("The reader starts one job with the board key, route and displayed revision", async () => {
  const input = await bound();
  expect(await call("press", input)).toEqual({ state: "running", job, notice: job.notice });
  expect(posts()).toEqual([["/api/reading", { harness: "claude", sid: "4a1c9e7d", provider: "claude",
    model: claude.reading_route.model, consent_token: claude.reading_route.consent_token, press: true, observer_model: 1, expected_revision: 1 }]]);
});
it("The reader adopts exactly the Codex draft, even on a different check provider", async () => {
  agents = [agent("codex", codex.session.sid)];
  for (const provider of ["codex", "claude"]) {
    read = { status: 200, body: { ...codex, reading_route: { ...codex.reading_route, provider } } };
    expect((await call("press", { ...await bound(), revision: 0, adopt: true })).state).toBe("running");
    expect(posts().at(-1)).toEqual(["/api/reading", {
      harness: "codex", sid: codex.session.sid, press: true, observer_model: 1, expected_revision: 0,
      consent_token: codex.reading_route.consent_token, provider, ...(provider === "claude" && { model: codex.reading_route.model }),
      adopt: "first-prompt", expected_prompt: "Review the queue", expected_prompt_at: codex.draft.at, prompt_fact: "u1",
    }]);
  }
});
it("The reader cannot act on a stale workspace, route, revision, board or session", async () => {
  const input = await bound();
  await expect(call("press", { ...input, typed_action: true })).rejects.toThrow();
  expect((await call("press", { ...input, revision: 0 })).state).toBe("revision-changed");
  expect((await call("press", { ...input, adopt: true })).state).toBe("adoption-refused");
  agents = [agent("claude", "different")];
  expect((await call("press", input)).state).toBe("ambiguous");
  agents = [agent()];
  for (const change of [{ reading_route: { ...claude.reading_route, model: "other" } },
    { session: { ...claude.session, sid: "different" } }, { contract_version: 2 }]) {
    read = { status: 200, body: { ...claude, ...change } };
    expect((await call("press", input)).state).not.toBe("running");
  }
  read = examples[1];
  health = { status: 200, body: { ok: true, port: fake.port, started: 5, version: "4.0.0" } };
  expect((await call("press", input)).state).toBe("changed");
  expect(posts()).toEqual([]);
});
it.each(([
  [403, null, "forbidden"], [400, null, "invalid-request"],
  [403, { reason: "page-outdated" }, "forbidden"],
  [400, { reason: "send-settings-changed" }, "invalid-request"],
  [409, { reason: "unrelated" }, "failed"],
  [403, { reading: { reason: "model-calls-paused" } }, "model-calls-paused"],
  [429, { reading: { reason: "daily-cap" } }, "daily-cap"],
  [503, { reading: { reason: "store-unavailable" } }, "store-unavailable"],
  [503, { reading: { reason: "run-disabled" } }, "run-disabled"],
  [422, { adoption_refused: true }, "adoption-refused"],
  [409, { reason: "revision-changed" }, "revision-changed"],
  [409, { reason: "provider-changed" }, "changed"],
  [409, { reason: "destination-changed" }, "changed"],
  [409, { reason: "in-flight", job }, "in-flight"],
  [409, { reason: "in-flight" }, "in-flight"],
  [200, { reason: "withheld", withheld: "cancelled" }, "cancelled"],
  [200, { reason: "withheld", withheld: "cancelled-unsent" }, "cancelled"],
  [200, { reason: "withheld", withheld: "busy" }, "failed"],
  [200, { reason: "no annotated session by that name" }, "not-found"],
  [202, { ok: true }, "failed"], [503, { reason: "private data" }, "failed"],
] as const).map(([status, body, state]) => ({ status, body, state })))(
  "The reader sees $state after one press with HTTP $status (case %#)", async ({ status, body, state }) => {
  action = { status, body };
  const result = await call("press", await bound());
  expect(result.state).toBe(state);
  expect(result.job).toEqual(body && "job" in body ? job : undefined);
  expect(JSON.stringify(result)).not.toContain("private data");
  expect(posts()).toHaveLength(1);
});
it("The reader sees the stored result while spending is disabled", async () => {
  for (const reason of ["model-calls-paused", "daily-cap"]) {
    read = { status: 200, body: { ...claude, reading_reason: reason } };
    expect(await call()).toMatchObject({ panel: { checked_at: claude.checked_at, reading_reason: reason } });
    expect((await call("press", await bound())).state).toBe(reason);
  }
  expect(posts()).toEqual([]);
});
it("The reader cancels only the named job and gets a fresh read on not-running", async () => {
  const { binding } = await bound();
  const input = { ...target, binding, job: job.id };
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  action = { status: 202, body: { ok: true, cancelling: true } };
  expect(await call("cancel", input)).toEqual({ state: "cancelling" });
  expect(posts()).toEqual([["/api/reading/cancel", { harness: "claude", sid: "4a1c9e7d",
    job: job.id, press: true, observer_model: 1 }]]);
  action = { status: 409, body: { reason: "not-running" } };
  expect((await call("cancel", input)).state).toBe("not-running");
  expect(fake.requests.at(-1)?.path).toBe(examples[1].path);
});
it.each(["Can't tell", "Too early to tell", "Goal too vague to check"])(
  "The reader cannot save after %s if a job started since opening the editor", async answer => {
    const panel = structuredClone(examples[answer === "Goal too vague to check" ? 13 : 12].body);
    if (answer === "Too early to tell") panel.drift_view.analysis.reasons = ["outcome-not-reached"];
    read = { status: 200, body: panel };
    const input = await goalInput();
    read = { status: 200, body: { ...panel, reading_job: job } };
    action = { status: 200, body: { ok: true, persisted: true, outcome: "stored", saved_revision: 2 } };
    const result = await call("save", { ...input, ...claudeProof, goal: "Keep the payment API" });
    expect(posts()).toEqual([]);
    expect(result).toEqual({ state: "save-refused" });
  });
it.each(["", "bad id", false, 123])("The daemon rejects malformed transcript proof %j before posting", async proof => {
  read = idle;
  await expect(call("save", { ...await goalInput(), goal: "First", revision: 0, expected_resume_id: proof })).rejects.toThrow();
  expect(posts()).toEqual([]);
});
it("The daemon ignores Claude proof on a Codex save", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  action = { status: 200, body: { ok: true, persisted: true, outcome: "stored", saved_revision: 1 } };
  expect(await call("save", { ...await goalInput(), ...claudeProof, revision: 0, goal: "First" })).toEqual({ state: "saved", revision: 1 });
  expect(posts()).toEqual([["/api/annotate", { harness: "codex", sid: codex.session.sid, goal: "First", expected_revision: 0 }]]);
});
it("The reader cannot save to a replacement transcript under the same short Claude Code ID", async () => {
  agents = [agent("claude", claude.session.sid)];
  read = idle;
  const input = { ...await goalInput(), goal: "My edit", expected_resume_id: claude.session.resume_id };
  read = { status: 200, body: { ...idle.body, session: { ...claude.session, resume_id: claude.session.sid + "-other" } } };
  expect(await call("save", input)).toMatchObject({ state: "save-refused" });
  expect(posts()).toEqual([]);
});
it.each([
  ["stored", true, 2, 2, "saved"], ["unchanged", true, 1, 1, "saved"],
  ["refused", false, null, 2, "revision-changed"], ["unreadable", false, null, 1, "save-refused"],
  ["stored", false, 2, 1, "save-refused"], ["stored", true, null, 1, "save-refused"],
  ["refused", true, 2, 1, "save-refused"],
] as const)("The reader verifies a %s goal receipt before accepting a save (case %#)", async (outcome, persisted, saved_revision, revision, state) => {
  read = idle;
  action = { status: 200, body: { ok: true, outcome, persisted, saved_revision, revision } };
  const result = await call("save", { ...await goalInput(), ...claudeProof, goal: "編輯" });
  expect(result.state).toBe(state);
  if (state === "saved") expect(result.revision).toBe(saved_revision);
  if (state === "revision-changed") expect(result.revision).toBe(2);
  expect(posts()).toEqual([["/api/annotate", { harness: "claude", sid: "4a1c9e7d", goal: "編輯",
    expected_revision: 1, expected_resume_id: claude.session.resume_id }]]);
});
it("The reader registers the actual Claude words for either copy or insertion", async () => {
  read = checkedClaude;
  const { binding } = await bound();
  const who = { ...target, ...claudeCheck, binding };
  action = { status: 200, body: { ok: true, parts: ["Follow ", { entry: "a" }, "this"], starter: "Fix" } };
  const result = await call("correction", { ...who, ...clock });
  expect(result).toMatchObject({ state: "correction", parts: ["Follow ", { entry: "a" }, "this"], starter: "Fix" });
  action = { status: 200, body: { ok: true, registered: true } };
  expect(await call("register", { ...who, text: "Fix this" })).toEqual({ state: "registered" });
  expect(posts()).toEqual([["/api/correction", { harness: "claude", sid: "4a1c9e7d", ...clock }],
    ["/api/correction/copied", { harness: "claude", sid: "4a1c9e7d", text: "Fix this" }]]);
});
it("The reader can repeat a pending Claude copy even after the plugin reloads", async () => {
  read = checkedClaude;
  const input = { ...await bound(), ...claudeCheck, text: "Fix this" };
  action = { status: 200, body: { ok: true, registered: true } };
  expect(await call("register", input)).toEqual({ state: "registered" });
  unload();
  start();
  action = { status: 200, body: unchangedCopy };
  expect(await call("register", input)).toEqual({ state: "registered" });
  expect(posts()).toEqual(Array(2).fill(["/api/correction/copied", { harness: "claude", sid: claude.session.sid, text: input.text }]));
});
it.each([
  { ok: true, registered: false }, { ...unchangedCopy, unchanged: false }, { ...unchangedCopy, unchanged: "true" },
  { ok: true }, { ok: true, unchanged: true }, { ...unchangedCopy, registered: null }, { ...unchangedCopy, ok: false },
])("The reader cannot reuse an earlier Claude success when the board replies %j", async body => {
  read = checkedClaude;
  const input = { ...await bound(), ...claudeCheck, text: "Fix this" };
  action = { status: 200, body: { ok: true, registered: true } };
  expect(await call("register", input)).toEqual({ state: "registered" });
  action = { status: 200, body };
  expect(await call("register", input)).toEqual({ state: "registration-refused" });
  expect(posts()).toHaveLength(2);
});
it("The reader cannot steer from a Codex draft with no check time or reading", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  const who = { ...target, revision: 0, checked_at: null, evidence: departureEvidence(codex), binding: (await call()).binding };
  expect(await call("correction", { ...who, ...clock })).toEqual({ state: "out-of-date" });
  expect(await call("register", who)).toEqual({ state: "out-of-date" });
  expect(posts()).toHaveLength(0);
});
it("The reader needs both confirmations for Codex and never receives the board receipt", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = checkedCodex;
  const who = { ...target, ...codexCheck, binding: (await call()).binding };
  expect((await call("register", who)).state).toBe("registration-refused");
  action = { status: 200, body: { ok: true, parts: ["Check"], copy_receipt: "a".repeat(64) } };
  expect(await call("correction", { ...who, ...clock })).toEqual({ state: "correction", parts: ["Check"] });
  for (const body of [{ ok: true }, { ok: true, registered: false }, { registered: true }, { ok: false, registered: true },
    { ok: true, registered: true }, unchangedCopy]) {
    action = { status: 200, body };
    expect((await call("register", who)).state).toBe(body.ok && body.registered ? "registered" : "registration-refused");
    expect(posts().at(-1)).toEqual(["/api/correction/copied", { harness: "codex", sid: codex.session.sid, receipt: "a".repeat(64) }]);
  }
});
it.each(["nothing", "too-long"])("The reader sees why a correction was refused (%s)", async reason => {
  read = checkedClaude;
  action = { status: 200, body: { ok: false, reason } };
  expect(await call("correction", { ...target, ...claudeCheck, binding: (await call()).binding, ...clock })).toEqual({ state: reason });
});

it("The reader can restart watch, reconnect and reload without a single press or cancel", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (const end of ["stop", "disconnect", "reload"]) {
    const { contract, handler } = handlers.get("watch")!;
    const ac = new AbortController();
    const events: unknown[] = [];
    const push = async (value: unknown) => { events.push(contract.event.parse(value)); };
    read = examples[1];
    const stop = handler(contract.input.parse(target), { paseo, signal: ac.signal, push }) as () => void;
    await vi.waitFor(() => expect(events).toHaveLength(1));
    read = { status: 200, body: { ...claude, reading_job: null } };
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(events[1]).toMatchObject({ panel: { reading_job: null } }));
    await vi.advanceTimersByTimeAsync(9000);
    expect(events).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(events).toHaveLength(3));
    await turns({ agent: agent() });
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(events).toHaveLength(4));
    if (end === "stop") stop();
    if (end === "disconnect") ac.abort();
    if (end === "reload") { unload(); start(); }
    await turns({ agent: agent() });
    expect(vi.getTimerCount()).toBe(0);
    const count = fake.requests.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(fake.requests).toHaveLength(count);
  }
  expect(posts()).toEqual([]);
});

it("The reader cannot receive a different session or act on a move between workspaces", async () => {
  const input = await bound();
  for (const change of [{ sid: "unrelated" }, { harness: "codex" }]) {
    read = { status: 200, body: { ...claude, session: { ...claude.session, ...change } } };
    expect(await call()).toEqual({ state: "ambiguous" });
  }
  const original = fake.answer;
  read = examples[1];
  fake.answer = path => {
    if (path.startsWith("/api/paseo/")) agents = [agent("claude", claude.session.resume_id, "a", "other")];
    return original(path);
  };
  expect((await call("press", input)).state).toBe("not-found");
  expect(posts()).toHaveLength(0);
});

it("The reader never gets state capabilities, request secrets or a raw service error", async () => {
  read = { status: 200, body: { ...claude, capabilities: { ingress: "private" }, tokens: ["private"] } };
  const result = await call();
  expect(JSON.stringify(result)).not.toContain("private");
  action = { status: 503, body: { reason: "private" } };
  expect(await call("press", await bound())).toEqual({ state: "failed" });
});

it("The reader receives a failed or cancelled check only when the board says it was withheld", async () => {
  for (const reason of ["cancelled-unsent", "no-result"]) {
    read = { status: 200, body: { ...claude, reading_job: null,
      session: { ...claude.session, annotation_reading_withheld_reason: reason },
      drift_view: { ...claude.drift_view, latest_check_withheld: true } } };
    expect((await call()).stopped).toBe(reason === "cancelled-unsent" ? "cancelled" : "failed");
  }
  read = { status: 200, body: { ...claude, session: { ...claude.session, annotation_reading_withheld_reason: "cancelled" },
    drift_view: { ...claude.drift_view, latest_check_withheld: true } } };
  expect((await call()).stopped).toBeUndefined();
  read = { status: 200, body: { ...claude, reading_job: null,
    session: { ...claude.session, annotation_reading_withheld_reason: "cancelled" },
    drift_view: { ...claude.drift_view, latest_check_withheld: false } } };
  expect((await call()).stopped).toBeUndefined();
});

it("The reader cannot spend against unreadable goals or a missing route", async () => {
  for (const changes of [{ goals_off: true }, { annotate_unreadable: "unreadable" }, { annotate: false }, { reading_route: null },
    { session: { ...claude.session, annotation_goal_unreadable: true } }]) {
    read = { status: 200, body: { ...claude, ...changes } };
    expect((await call("press", await bound())).state).toBe("unavailable");
  }
  expect(posts()).toHaveLength(0);
});

it("The reader cannot cancel a replacement job or reuse a stale correction receipt", async () => {
  const who = { ...target, binding: (await call()).binding };
  check = stored("claude:" + claude.session.resume_id, "unrelated");
  expect(await call("cancel", { ...who, job: "different" })).toEqual({ state: "ambiguous" });
  read = checkedClaude;
  expect(await call("register", { ...who, ...claudeCheck })).toEqual({ state: "registration-refused" });
  expect(posts()).toHaveLength(0);
  agents = [agent("codex", codex.session.sid)];
  read = checkedCodex;
  const next = { ...target, ...codexCheck, binding: (await call()).binding };
  action = { status: 200, body: { ok: true, parts: ["Check"], copy_receipt: "b".repeat(64) } };
  await call("correction", { ...next, ...clock });
  action = { status: 200, body: { ok: true, parts: ["Other"] } };
  expect((await call("correction", { ...next, ...clock })).state).toBe("registration-refused");
  expect((await call("register", next)).state).toBe("registration-refused");
  expect(posts()).toHaveLength(2);
});

it("The reader never sends a write through a redirect", async () => {
  const input = await bound();
  action = { status: 307, redirect: "/other", body: {} };
  expect(await call("press", input)).toEqual({ state: "unavailable" });
  expect(posts()).toHaveLength(1);
  read = action;
  expect(await call("press", input)).toEqual({ state: "unavailable" });
  health = action;
  expect(await call()).toEqual({ state: "no-board" });
  expect(fake.requests.some(r => r.path === "/other")).toBe(false);
});

it("The reader sees no mismatched badge, even in a same-size response", async () => {
  read = examples[0];
  expect(await call("badges", {})).toEqual({ state: "unavailable" });
});
it("The reader can close a watch during lookup without receiving an event", async () => {
  const { handler } = handlers.get("watch")!;
  const push = vi.fn();
  const ac = new AbortController();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const delayed = { agents: { ref: () => ({ refresh: async () => { await pending; return { agent: agent() }; } }) } };
  handler(target, { paseo: delayed, signal: ac.signal, push });
  ac.abort();
  release();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(push).not.toHaveBeenCalled();
  expect(fake.requests).toHaveLength(0);
});

it("The reader gets deterministic discovery and skips malformed names", async () => {
  const second = await board();
  const healthy = second.answer;
  second.answer = path => path === "/api/health" ? healthy(path) : read;
  await publish(second.port, 10);
  expect((await call()).port).toBe(Math.min(fake.port, second.port));
  const other = join(home, "invalid");
  await mkdir(other);
  vi.stubEnv("PASEO_COMPASS_HOME", other);
  for (const name of ["compass-0" + fake.port + ".json", "compass-" + fake.port + ".json.bak"]) {
    await link(join(home, "empty-" + fake.port), join(other, name));
  }
  await mkdir(join(other, "compass-" + fake.port + ".json"));
  expect((await call()).state).toBe("no-board");
});
it("The reader skips an unhealthy board and keeps the compatible newer patch", async () => {
  health = { status: 503, body: { ok: true, port: fake.port, version: "3.9.0" } };
  expect(await call()).toEqual({ state: "no-board" });
  health.status = 200;
  expect((await call()).state).toBe("panel");
});
it("The reader gets no badge reads when all daemon agents are ineligible", async () => {
  agents = [agent("other"), agent("claude", "x&all=1"), agent("codex", null)];
  expect(await call("badges", {})).toEqual({ state: "badges", checks: [] });
  expect(fake.requests).toHaveLength(0);
});
it("The reader gets an ambiguous answer for an unsafe Codex key even if a board claims it", async () => {
  const sid = "a".repeat(64);
  agents = [agent("codex", sid)];
  read = { status: 200, body: { ...codex, session: { ...codex.session, sid }, drift_view: { ...codex.drift_view, sid } } };
  expect(await call()).toEqual({ state: "ambiguous" });
});
it("The reader cannot substitute the draft or send an invalid clock", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  const input = { ...await bound(), revision: 0 };
  expect((await call("press", input)).state).toBe("failed");
  read = { status: 200, body: { ...codex, draft: { ...codex.draft, text: "Changed" } } };
  expect((await call("press", { ...input, adopt: true })).state).toBe("changed");
  const who = { ...input, checked_at: codex.checked_at };
  for (const utc_offset_minutes of [-961, 961, 1.1]) {
    await expect(call("correction", { ...who, ...clock, utc_offset_minutes })).rejects.toThrow();
  }
  await expect(call("save", { ...target, binding: input.binding, revision: 0, ...claudeProof, goal: "x".repeat(1001) })).rejects.toThrow();
  await expect(call("register", { ...who, text: "x".repeat(9701) })).rejects.toThrow();
  expect(posts()).toHaveLength(0);
});
it("The reader never mistakes a refusal for a completed action", async () => {
  read = checkedClaude;
  const input = await bound();
  const who = { ...target, binding: input.binding };
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  for (const status of [403, 503]) {
    action = { status, body: { ok: false } };
    for (const [name, args, fallback] of [
      ["cancel", { ...who, job: job.id }, "failed"],
      ["save", { ...who, revision: input.revision, ...claudeProof, goal: "draft" }, "save-refused"],
      ["correction", { ...who, ...claudeCheck, ...clock }, "correction-refused"],
      ["register", { ...who, ...claudeCheck, text: "change" }, "registration-refused"],
    ] as const) {
      expect((await call(name, args)).state).toBe(status === 403 && name !== "register" ? "forbidden" : fallback);
    }
  }
});

it.each(["save", "register"])("The reader's %s never leaves after the verified socket closes", async name => {
  read = idle;
  if (name === "register") {
    agents = [agent("codex", codex.session.sid)];
    read = checkedCodex;
  }
  const who = { ...target, binding: (await call()).binding };
  if (name === "register") {
    action = { status: 200, body: { ok: true, parts: ["fix"], copy_receipt: "a".repeat(64) } };
    expect((await call("correction", { ...who, ...codexCheck, ...clock })).state).toBe("correction");
  }
  fake.requests.length = 0;
  const original = fake.answer;
  fake.answer = path => ({ ...original(path), close: path.includes("/session?") });
  const args = name === "save" ? { ...who, ...claudeProof, revision: 1, goal: "edit" } : { ...who, ...codexCheck };
  expect(await call(name, args)).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
  expect(new Set(fake.requests.map(r => r.socket)).size).toBe(1);
});
it.each(["pid", "started", "marker"])("The reader sends no goal after the last lookup changes the board's %s", async field => {
  read = idle;
  const input = await goalInput();
  const ref = paseo.agents.ref;
  let count = 0;
  vi.spyOn(paseo.agents, "ref").mockImplementation(id => ({ refresh: async () => {
    if (++count === 2) {
      if (field === "marker") await rm(join(home, `compass-${fake.port}.json`));
      else health = { ...health, body: { ...health.body as object, [field]: 1001 } };
    }
    return ref(id).refresh();
  } }));
  expect(await call("save", { ...input, ...claudeProof, goal: "edit" })).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
});
it("The reader sends the action only on the socket checked again after the last lookup", async () => {
  const input = await bound();
  fake.requests.length = 0;
  expect((await call("press", input)).state).toBe("running");
  expect(fake.requests.map(r => r.path)).toEqual(["/api/health", examples[1].path, "/api/health", "/api/reading"]);
  expect(new Set(fake.requests.map(r => r.socket)).size).toBe(1);
});
it("The reader never reconnects for a POST if the last health reply closes the socket", async () => {
  const input = await bound();
  let n = 0;
  const original = fake.answer;
  fake.answer = path => ({ ...original(path), close: path === "/api/health" && ++n === 2 });
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
});

it("The reader follows a board on a new port and cannot use the old binding", async () => {
  const input = await bound();
  const next = await board();
  const healthy = next.answer;
  next.answer = path => path === "/api/health" ? healthy(path) : read;
  await rm(join(home, `compass-${fake.port}.json`));
  await publish(next.port, 12);
  expect(await call()).toMatchObject({ state: "panel", port: next.port });
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(next.requests.filter(r => r.method === "POST")).toHaveLength(0);
});
it("The reader refuses a check if a newer board appears during the last agent lookup", async () => {
  const input = await bound();
  const next = await board();
  let count = 0;
  vi.spyOn(paseo.agents, "ref").mockImplementation(() => ({ refresh: async () => {
    if (++count === 2) await publish(next.port, 12);
    return { agent: agent() };
  } }));
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
  expect(next.requests.some(r => r.method === "POST")).toBe(false);
});
it("The reader never sees a different check or a prefix collision", async () => {
  for (const delta of [
    { drift_view: { ...claude.drift_view, sid: "other" } },
    { drift_view: { ...claude.drift_view, harness: "codex" } },
    { reading_route: { ...claude.reading_route, harness: "codex" } },
    { session: { ...claude.session, resume_id: null } },
    { session: { ...claude.session, resume_id: claude.session.sid + "-other" } },
    { session: { ...claude.session, sid: "4a1" }, drift_view: { ...claude.drift_view, sid: "4a1" } },
  ]) {
    read = { status: 200, body: { ...claude, ...delta } };
    expect(await call()).toEqual({ state: "ambiguous" });
  }
  agents = [agent("claude", claude.session.resume_id.toUpperCase())];
  read = examples[1];
  expect((await call()).state).toBe("panel");
});

const stored = (session: string, sid?: string) => ({ status: 200, body: { contract_version: 1,
  checks: [{ ...examples[3].body.checks[0], session, sid }] } });
it("The reader gets only a matching unambiguous board key on a stored check", async () => {
  const full = claude.session.resume_id;
  read = stored("claude:" + full, claude.session.sid.toUpperCase());
  expect(await call("badges", {})).toMatchObject({ state: "badges", checks: [{ status: "ok" }] });
  for (const key of [undefined, "other", "4a1", full + "-other"]) {
    read = stored("claude:" + full, key);
    expect((await call("badges", {})).state).toBe("ambiguous");
  }
  const long = "a".repeat(64);
  agents = [agent("codex", long)];
  read = stored("codex:" + long, long);
  expect((await call("badges", {})).state).toBe("ambiguous");
});
it("The reader cannot spend or see badges after the agent is archived", async () => {
  const input = await bound();
  fake.requests.length = 0;
  Object.assign(agents[0], { archivedAt: "2026-12-12", status: "closed" });
  expect(await call("press", input)).toEqual({ state: "not-found" });
  expect(await call("badges", {})).toEqual({ state: "badges", checks: [] });
  expect(fake.requests).toHaveLength(0);
});
it("The reader sees a starting agent only when a provider ID can still arrive", async () => {
  for (const status of ["closed", "error", "initializing"]) {
    agents = [Object.assign(agent("claude", null), { status })];
    expect((await call()).state).toBe(status === "initializing" ? "starting" : "not-found");
  }
  agents = [Object.assign(agent(), { status: "closed" })];
  expect((await call()).state).toBe("panel");
});
it("The reader makes no wrong-harness query when the runtime and agent providers disagree", async () => {
  Object.assign(agents[0].runtimeInfo, { provider: "codex" });
  expect((await call()).state).toBe("changed");
  expect(await call("badges", {})).toEqual({ state: "badges", checks: [] });
  expect(fake.requests).toHaveLength(0);
});
it("The reader cannot spend after the same agent switches sessions during lookup", async () => {
  const input = await bound();
  const answer = fake.answer;
  fake.answer = path => {
    if (path.startsWith("/api/paseo/")) agents = [agent("claude", "new-id")];
    return answer(path);
  };
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
});

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { release, wait };
}

it.each(["listing", "lookup", "metadata"])("The reader's deadline covers a stalled %s and prevents late spending", async stage => {
  const input = await bound();
  const pause = deferred();
  const original = nodeSignal.timeout.bind(nodeSignal);
  vi.spyOn(nodeSignal, "timeout").mockImplementation(ms => original(ms === 25000 ? 80 : ms));
  let calls = 0;
  if (stage === "listing") {
    vi.spyOn(paseo.agents, "list").mockImplementation(async () => {
      await pause.wait;
      return { entries: [], pageInfo: { hasMore: false } };
    });
  } else if (stage === "lookup") {
    vi.spyOn(paseo.agents, "ref").mockImplementation(() => ({ refresh: async () => {
      if (++calls === 2) await pause.wait;
      return { agent: agent() };
    } }));
  } else {
    await publish(99998, 1);
    const more = await board();
    await publish(more.port, 1);
    const stat = fs.lstat;
    vi.spyOn(fs, "lstat").mockImplementation(async path => {
      calls++;
      await pause.wait;
      return stat(path);
    });
  }
  const result = stage === "listing" ? call("badges", {}) : call("press", input);
  const first = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve("pending"), 400))]);
  pause.release();
  expect(first).toEqual({ state: "unavailable" });
  expect(await result).toEqual(first);
  await new Promise(resolve => setTimeout(resolve, 25));
  if (stage === "metadata") expect(calls).toBe(1);
  expect(posts()).toHaveLength(0);
});

it("The reader skips invalid ports before checking file metadata", async () => {
  await publish(99999, 20);
  const stat = vi.spyOn(fs, "lstat");
  expect((await call()).state).toBe("panel");
  expect(stat.mock.calls.some(([path]) => String(path).endsWith("99999.json"))).toBe(false);
});

it("The reader refuses an incomplete directory scan instead of choosing an older board", async () => {
  const entries = Array.from({ length: 4097 }, () => ({ name: "unrelated" }));
  vi.spyOn(fs, "opendir").mockResolvedValue({
    async *[Symbol.asyncIterator]() { yield* entries; },
  } as unknown as Awaited<ReturnType<typeof fs.opendir>>);
  expect(await call()).toEqual({ state: "unavailable" });
  expect(fake.requests).toHaveLength(0);
});
it("The reader gets another watch event after a protocol switch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { handler } = handlers.get("watch")!;
  const push = vi.fn();
  const ac = new AbortController();
  const healthy = health;
  health = { status: 101, body: {} };
  handler(target, { paseo, signal: ac.signal, push });
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ state: "no-board" }));
  health = healthy;
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith(expect.objectContaining({ state: "panel" })));
  ac.abort();
  expect(posts()).toHaveLength(0);
});

it.each(["ambiguous", "changed"])("The reader can cancel by job ID when a focused read says %s", async reason => {
  const input = { ...target, binding: (await call()).binding, job: job.id };
  fake.requests.length = 0;
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  read = { status: 409, body: { contract_version: 1, reason } };
  action = { status: 202, body: { ok: true, cancelling: true } };
  expect(await call("cancel", input)).toEqual({ state: "cancelling" });
  expect(fake.requests.filter(r => r.path.includes("/session?"))).toHaveLength(0);
  expect(posts()).toHaveLength(1);
  expect(posts()[0][1]).toMatchObject({ sid: claude.session.sid, job: job.id });
  expect((await call()).state).toBe(reason === "changed" ? "retry" : "ambiguous");
});

it("The reader retries a replaced transcript without calling it ambiguous", async () => {
  read = { status: 409, body: { contract_version: 1, reason: "changed" } };
  expect(await call()).toEqual({ state: "retry" });
  expect(posts()).toHaveLength(0);
});

it("The reader keeps the named Cancel result even if the follow-up read fails", async () => {
  const input = { ...target, binding: (await call()).binding, job: job.id };
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  action = { status: 409, body: { reason: "not-running" } };
  read = { status: 409, body: { contract_version: 1, reason: "ambiguous" } };
  expect(await call("cancel", input)).toEqual({ state: "not-running" });
  read = { status: 200, body: { ...claude, reading_job: { ...job, id: "replacement" } } };
  expect(await call("cancel", input)).toMatchObject({
    state: "not-running", panel: { reading_job: { id: "replacement" } }, binding: input.binding,
  });
  expect(posts().map(([, body]) => body.job)).toEqual([job.id, job.id]);
});
it("The reader cannot cancel after the session mapping or board changes", async () => {
  const input = { ...target, binding: (await call()).binding, job: job.id };
  check = stored("claude:" + claude.session.resume_id, claude.session.resume_id);
  expect((await call("cancel", input)).state).toBe("changed");
  agents = [agent("claude", claude.session.sid + "-other")];
  check = stored("claude:" + agents[0].runtimeInfo.sessionId, claude.session.sid);
  expect((await call("cancel", input)).state).toBe("changed");
  agents = [agent()];
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  health = { ...health, body: { ...health.body as object, started: 999 } };
  expect((await call("cancel", input)).state).toBe("changed");
  expect(posts()).toHaveLength(0);
});

it("The reader needs explicit confirmation before copying or inserting Claude words", async () => {
  read = checkedClaude;
  const who = { ...target, ...claudeCheck, binding: (await call()).binding };
  expect(await call("register", { ...who, text: "  " })).toEqual({ state: "registration-refused" });
  expect(posts()).toHaveLength(0);
  for (const body of [{ ok: true }, { ok: true, registered: false }, { registered: true }, { ok: false, registered: true },
    { ok: true, registered: true }]) {
    action = { status: 200, body };
    expect((await call("register", { ...who, text: "Back to my goal" })).state)
      .toBe(body.ok && body.registered ? "registered" : "registration-refused");
  }
  expect(posts()).toHaveLength(5);
});
it("The reader sees a revision conflict on discard only when there was a revision", async () => {
  read = idle;
  action = { status: 200, body: { ok: true, persisted: false, outcome: "refused", revision: null, saved_revision: null } };
  expect(await call("save", { ...await goalInput(), ...claudeProof, goal: "edit" })).toEqual({ state: "revision-changed", revision: 0 });
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  expect(await call("save", { ...await goalInput(), goal: "edit", revision: 0 })).toEqual({ state: "save-refused" });
  expect(posts()).toHaveLength(2);
});

it("The reader gets documented evidence and route limits without private additions", async () => {
  const marker = { reader_words: "private", correction_copy_key: "private" };
  const route = claude.reading_route;
  const view = claude.drift_view;
  const extendedJob = { ...job, ...marker, steps: [{ ...job.steps[0], ...marker }], notice: { ...job.notice, ...marker } };
  read = { status: 200, body: { ...claude, ...marker, entries_since: 0,
    citations: [{ ...claude.citations[0], uuid: "u", ...marker }, { ...claude.citations[0], ordinal: 42, ...marker }],
    reading_route: { ...route, ...marker, learned_context: { limit_tokens: 321, learned_at: 123, ...marker },
      capacity: { ...route.capacity, ...marker } },
    session: { ...claude.session, ...marker, reading_eligibility: { ...claude.session.reading_eligibility, ...marker } },
    reading_job: extendedJob, drift_view: { ...view, lines: [{ ...view.lines[0], ...marker }], ...marker },
  } };
  const result = await call();
  expect(result).toMatchObject({ panel: { entries_since: 0, citations: [{ uuid: "u" }, { ordinal: 42 }],
    reading_route: { ...route, learned_context: { limit_tokens: 321, learned_at: 123 } }, drift_view: view } });
  expect(JSON.stringify(result)).not.toContain("private");
  action = { status: 202, body: { ok: true, job: extendedJob, notice: extendedJob.notice } };
  const started = await call("press", { ...target, binding: result.binding, evidence: departureEvidence(result.panel as Panel), revision: 1 });
  expect(started).toMatchObject({ state: "running", job: { id: job.id }, notice: job.notice });
  expect(JSON.stringify(started)).not.toContain("private");
});

it("The reader sees only known reasons when Compass withholds a check", async () => {
  const input = await bound();
  for (const withheld of ["private-detail", "settling"]) {
    action = { status: 200, body: { reason: "withheld", withheld } };
    expect(await call("press", input)).toEqual(withheld === "settling" ?
      { state: "failed", reason: "settling" } : { state: "failed" });
  }
});

it.each([
  ["the provider", { provider: "codex" }],
  ["only the CLI provider label", { label: "Claude CLI" }],
  ["the model", { model: "another" }],
  ["the destination", { destination: "other" }],
  ["the destination for words", { words_destination: "other" }],
  ["the consent token", { consent_token: "a".repeat(64) }],
  ["CI reading", { ci_read: "on" }],
  ["tool output", { tool_output: "Tool output is excluded." }],
  ["the disclosure", { disclosure: "Only the goal is sent." }],
  ["a disclosure part", { disclosure_parts: ["Only the goal is sent."] }],
] as const)("The reader must press again when %s changes", async (_, change) => {
  // Change one field at a time, even when the board normally updates the wording too.
  const route = { ...claude.reading_route, ci_read: "off" };
  read = { status: 200, body: { ...idle.body, reading_route: route } };
  const input = await bound();
  read = { status: 200, body: { ...idle.body, reading_route: { ...route, ...change } } };
  const result = await call("press", input);
  expect(posts()).toHaveLength(0);
  expect(result).toEqual({ state: "changed" });
  expect((await call("press", await bound())).state).toBe("running");
  expect(posts().map(([path]) => path)).toEqual(["/api/reading"]);
});

it("The reader can still start a check when only the first-check notice is no longer due", async () => {
  read = idle;
  const input = await bound();
  read = { status: 200, body: { ...idle.body, reading_route: { ...claude.reading_route, notice_due: false } } };
  expect((await call("press", input)).state).toBe("running");
  expect(posts().map(([path]) => path)).toEqual(["/api/reading"]);
});

it.each(["", undefined, "   ", " \t\n "])("The reader cannot start a check with a fresh binding when the disclosure is %j", async disclosure => {
  read = { status: 200, body: { ...idle.body, reading_route: { ...claude.reading_route, disclosure } } };
  const result = await call("press", await bound());
  expect(posts()).toHaveLength(0);
  expect(result).toEqual({ state: "unavailable" });
});

it.each([undefined, "", " \t\n ", "\u200b", "\u2060", "\u200c", "\u200d", "\u200c\u200d", "\u00ad", " \u0085\u202e ",
  "\u2800", "\u3164"])("The reader cannot start a check with a disclosure alone when both destination names are %j", async name => {
  const route = { ...claude.reading_route, words_destination: name, destination: name,
    disclosure: "Compass cannot name where your settings send your goal and messages." };
  read = { status: 200, body: { ...idle.body, reading_route: route } };
  const result = await call("press", await bound());
  expect(posts()).toHaveLength(0);
  expect(result).toEqual({ state: "unavailable" });
});

it("The reader cannot adopt a Codex draft to start a check without a destination", async () => {
  agents = [agent("codex", codex.session.sid)];
  const route = { ...codex.reading_route, words_destination: undefined, destination: undefined,
    disclosure: "Compass cannot name the destination." };
  read = { status: 200, body: { ...codex, reading_route: route } };
  const result = await call("press", { ...await bound(), revision: 0, adopt: true });
  expect(posts()).toHaveLength(0);
  expect(result).toEqual({ state: "unavailable" });
});

it("The reader cannot check a saved goal through an unnamed fallback route", async () => {
  const route = { ...claude.reading_route, words_destination: "", destination: "", fallback: true,
    disclosure: "Compass cannot name the destination." };
  read = { status: 200, body: { ...idle.body, reading_route: route } };
  const result = await call("press", await bound());
  expect(posts()).toHaveLength(0);
  expect(result).toEqual({ state: "unavailable" });
});

it.each(["words_destination", "destination"])("The reader can start one check when only %s names the recipient", async field => {
  const route = { ...claude.reading_route, words_destination: "\u200b", destination: " ", [field]: "Anthropic" };
  read = { status: 200, body: { ...idle.body, reading_route: route } };
  const snapshot = await call() as Snapshot;
  expect(project(snapshot, target, "Alpha")).toMatchObject({ session: { blocked: undefined, route: { destination: "Anthropic" } } });
  expect((await call("press", { ...target, binding: snapshot.binding, evidence: departureEvidence(snapshot.panel as Panel), revision: 1 })).state).toBe("running");
  expect(posts().map(([path]) => path)).toEqual(["/api/reading"]);
});

it("The reader cannot spend without a goal, a known provider and a Claude model", async () => {
  for (const change of [{ provider: "other" }, { model: null }]) {
    read = { status: 200, body: { ...claude, reading_route: { ...claude.reading_route, ...change } } };
    expect(await call("press", await bound())).toEqual({ state: "unavailable" });
  }
  read = { status: 200, body: { ...claude, session: { ...claude.session, annotation_goal: null } } };
  expect(await call("press", await bound())).toEqual({ state: "failed" });
  expect(posts()).toEqual([]);
});

it("The reader sees no running job when Compass sends a job but refuses the press", async () => {
  action = { status: 202, body: { ok: false, job } };
  expect(await call("press", await bound())).toEqual({ state: "failed" });
  expect(posts()).toHaveLength(1);
});

it("The reader cannot register a malformed Codex receipt", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = checkedCodex;
  const who = { ...target, ...codexCheck, binding: (await call()).binding };
  for (const copy_receipt of ["a".repeat(63), "a".repeat(65), "z".repeat(64), 7]) {
    action = { status: 200, body: { ok: true, parts: ["Check"], copy_receipt } };
    expect(await call("correction", { ...who, ...clock })).toEqual({ state: "registration-refused" });
    expect(await call("register", who)).toEqual({ state: "registration-refused" });
  }
  expect(posts().map(([path]) => path)).toEqual(Array(4).fill("/api/correction"));
});

it("The reader can register only the hundred most recent Codex corrections", async () => {
  read = checkedCodex;
  action = { status: 200, body: { ok: true, parts: ["Check"], copy_receipt: "a".repeat(64) } };
  const views = [];
  for (let i = 0; i <= 100; i++) {
    const who = { ...target, agentId: String(i) };
    agents.push(agent("codex", codex.session.sid, who.agentId));
    const view = { ...who, ...codexCheck, binding: (await call("panel", who)).binding };
    views.push(view);
    expect((await call("correction", { ...view, ...clock })).state).toBe("correction");
  }
  action = { status: 200, body: { ok: true, registered: true } };
  expect(await call("register", views[0])).toEqual({ state: "registration-refused" });
  expect(await call("register", views[1])).toEqual({ state: "registered" });
  expect(posts().filter(([path]) => path === "/api/correction/copied")).toHaveLength(1);
});

it("The reader gets badges across daemon pages only for agents with a workspace", async () => {
  const page = { hasMore: true, nextCursor: "next" };
  const list = vi.spyOn(paseo.agents, "list")
    .mockResolvedValueOnce({ entries: [{ agent: agent() }, { agent: agent("claude", "hidden", "c", "") }], pageInfo: page })
    .mockResolvedValueOnce({ entries: [{ agent: agent("codex", codex.session.sid, "b", "second") }], pageInfo: { hasMore: false } });
  const sessions = ["claude:" + claude.session.resume_id, "codex:" + codex.session.sid];
  check = { status: 200, body: { contract_version: 1, checks: sessions.map(session => ({ session, status: "unavailable" })) } };
  expect(await call("badges", {})).toMatchObject({ state: "badges", checks: [target, { agentId: "b", workspaceId: "second" }] });
  expect(list).toHaveBeenNthCalledWith(2, { page: { limit: 50, cursor: "next" } });
  expect(fake.requests.map(r => r.path)).toEqual(["/api/health", "/api/paseo/checks?session=" + sessions.join("&session=")]);
});

it("The reader gets a fast refresh for their own turn during delivery and ignores other agents", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  read = { status: 200, body: { ...claude, reading_job: null } };
  const pause = deferred();
  const push = vi.fn(() => pause.wait);
  const ac = new AbortController();
  handlers.get("watch")!.handler(target, { paseo, signal: ac.signal, push });
  await vi.waitFor(() => expect(push).toHaveBeenCalledOnce());
  await turns({ agent: agent() });
  pause.release();
  await vi.advanceTimersByTimeAsync(2000);
  await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(2));
  await turns({ agent: agent("claude", "other", "b") });
  await vi.advanceTimersByTimeAsync(2500);
  expect(vi.getTimerCount()).toBe(1);
  expect(push).toHaveBeenCalledTimes(2);
  ac.abort();
  expect(posts()).toEqual([]);
});

it("The reader leaves no watch after a failed delivery or a plugin reload", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const push = vi.fn().mockRejectedValue(new Error("disconnected"));
  const ac = new AbortController();
  const signals = vi.spyOn(nodeSignal, "any");
  handlers.get("watch")!.handler(target, { paseo, signal: ac.signal, push });
  const watch = signals.mock.results[0].value as AbortSignal;
  await vi.waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(watch.aborted).toBe(true);
  await turns({ agent: agent() });
  await vi.advanceTimersByTimeAsync(20000);
  expect(push).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  unload();
  expect(removeHook).toHaveBeenCalledOnce();
  expect(posts()).toEqual([]);
});

it("The reader skips a board that denies health or reports the wrong port", async () => {
  for (const change of [{ ok: false }, { port: 0 }]) {
    health = { status: 200, body: { ok: true, port: fake.port, version: "4.0.0", ...change } };
    expect(await call()).toEqual({ state: "no-board" });
  }
  expect(fake.requests.map(r => r.path)).toEqual(["/api/health", "/api/health"]);
});

it("The reader needs a matching agent and harness even when session keys coincide", async () => {
  vi.spyOn(paseo.agents, "ref").mockReturnValueOnce({ refresh: async () => ({ agent: agent("claude", "id", "other") }) });
  expect(await call()).toEqual({ state: "not-found" });
  agents = [agent("codex", claude.session.sid)];
  read = { status: 200, body: { ...claude, reading_route: null } };
  expect(await call()).toEqual({ state: "ambiguous" });
  agents = [agent()];
  read = { status: 200, body: { ...claude, session: { ...claude.session, sid: "deadbeef" },
    drift_view: { ...claude.drift_view, sid: "deadbeef" } } };
  expect(await call()).toEqual({ state: "ambiguous" });
  const answer = fake.answer;
  read = examples[1];
  fake.answer = path => {
    if (path.startsWith("/api/paseo/")) agents = [agent("codex")];
    return answer(path);
  };
  expect(await call()).toEqual({ state: "changed" });
});

it("The reader cannot use a success body on the wrong HTTP status or without acknowledgement", async () => {
  read = checkedClaude;
  const input = await bound();
  const who = { ...target, binding: input.binding };
  check = stored("claude:" + claude.session.resume_id, claude.session.sid);
  for (const [name, args, status, body, state] of [
    ["cancel", { ...who, job: job.id }, 202, { cancelling: true }, "failed"],
    ["save", { ...who, revision: input.revision, ...claudeProof, goal: "draft" }, 200, { persisted: true, saved_revision: 2, outcome: "stored" }, "save-refused"],
    ["correction", { ...who, ...claudeCheck, ...clock }, 200, { parts: ["Check"] }, "correction-refused"],
    ["register", { ...who, ...claudeCheck, text: "change" }, 200, { registered: true }, "registration-refused"],
    ["press", input, 202, { job }, "failed"],
  ] as const) {
    action = { status: 500, body: { ...body, ok: true } };
    expect(await call(name, args)).toEqual({ state });
    action = { status, body: { ...body, ok: false } };
    expect(await call(name, args)).toEqual({ state });
  }
  action = { status: 202, body: { ok: true, cancelling: false } };
  expect(await call("cancel", { ...who, job: job.id })).toEqual({ state: "failed" });
  expect(posts()).toHaveLength(11);
});

it("The reader cannot act on malformed IDs, revisions, adoption choices or clocks", async () => {
  const input = await bound();
  const who = { ...target, binding: input.binding };
  fake.requests.length = 0;
  for (const delta of [{ agentId: "" }, { workspaceId: "w".repeat(257) }, { revision: -1 }, { revision: 0.5 },
    { adopt: "yes" }, { binding: "g".repeat(64) }]) {
    await expect(call("press", { ...input, ...delta })).rejects.toThrow();
  }
  await expect(call("cancel", { ...who, job: "" })).rejects.toThrow();
  await expect(call("register", { ...who, ...claudeCheck, text: "" })).rejects.toThrow();
  await expect(call("correction", { ...who, ...claudeCheck, ...clock, time_zone: "a".repeat(129) })).rejects.toThrow();
  agents = [agent("claude", "a".repeat(129))];
  expect(await call()).toEqual({ state: "invalid-request" });
  expect(fake.requests).toHaveLength(0);
});

it("The reader never gets a correction without usable parts", async () => {
  read = checkedClaude;
  const args = { ...target, ...claudeCheck, binding: (await call()).binding, ...clock };
  for (const parts of [[], [42], null]) {
    action = { status: 200, body: { ok: true, parts } };
    expect(await call("correction", args)).toEqual({ state: "correction-refused" });
  }
});

it("The reader can leave before watching or while the host delivers the first panel", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { handler } = handlers.get("watch")!;
  const ac = new AbortController();
  const push = vi.fn(() => ac.abort());
  const timeout = vi.spyOn(nodeSignal, "timeout");
  const closed = new AbortController();
  closed.abort();
  handler(target, { paseo, signal: closed.signal, push });
  expect(timeout).not.toHaveBeenCalled();
  handler(target, { paseo, signal: ac.signal, push });
  await vi.waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(vi.getTimerCount()).toBe(0);
  expect(fake.requests).toHaveLength(2);
});

it("The reader sends nothing if the board cannot identify its process or reuse the health socket", async () => {
  const input = await bound();
  const live = health;
  for (const change of [{ pid: undefined }, { started: undefined }]) {
    health = { ...live, body: { ...live.body as object, ...change } };
    const current = await bound();
    expect(await call("press", current)).toEqual({ state: "changed" });
  }
  health = { ...live, close: true };
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toHaveLength(0);
});

it("The reader cannot cancel from an incomplete, ambiguous or unrelated stored reply", async () => {
  const input = { ...target, binding: (await call()).binding, job: job.id };
  const session = "claude:" + claude.session.resume_id;
  const row = { ...examples[3].body.checks[0], session };
  for (const [checks, state] of [
    [[], "unavailable"], [[row, row], "unavailable"], [[{ ...row, session: "claude:other" }], "unavailable"],
    [[{ session, status: "ambiguous" }], "ambiguous"], [[{ session, status: "not-found" }], "not-found"],
  ] as const) {
    check = { status: 200, body: { contract_version: 1, checks } };
    expect(await call("cancel", input)).toEqual({ state });
  }
  check = stored(session, claude.session.sid);
  const answer = fake.answer;
  fake.answer = path => {
    if (path.startsWith("/api/paseo/checks")) agents = [agent("claude", "replacement")];
    return answer(path);
  };
  expect(await call("cancel", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader cannot reuse a binding for a different workspace or agent with the same session", async () => {
  const input = await bound();
  for (const change of [{ workspaceId: "other" }, { agentId: "other" }]) {
    const who = { ...input, ...change };
    agents = [agent("claude", claude.session.resume_id, who.agentId, who.workspaceId)];
    expect(await call("press", who)).toEqual({ state: "changed" });
  }
  expect(posts()).toEqual([]);
});

it("The reader reserves one connection only for the four requests of an action", async () => {
  const input = await bound();
  const reads = fake.requests.splice(0);
  expect(reads).toHaveLength(2);
  for (const req of reads) expect(req.headers.join(" ")).not.toMatch(/x-compass-client/i);
  expect((await call("press", input)).state).toBe("running");
  expect(fake.requests.map(r => r.path)).toEqual(["/api/health", examples[1].path, "/api/health", "/api/reading"]);
  for (const { headers } of fake.requests) {
    const values = (key: string) => headers.flatMap((name, i) =>
      i % 2 === 0 && name.toLowerCase() === key ? [headers[i + 1]] : []);
    expect(values("x-compass-client")).toEqual(["paseo"]);
    expect(values("connection")).toEqual(["keep-alive"]);
    expect(values("user-agent")).toEqual([]);
  }
});

it("The reader still sees a quote when its transcript identity is unknown", async () => {
  read = { status: 200, body: { ...claude, citations: [{ ...claude.citations[0], uuid: null }] } };
  expect(await call()).toMatchObject({ state: "panel", panel: { citations: [{ uuid: null }] } });
});

it("The reader gets the optional selection count without unrelated diagnostic fields", async () => {
  read = { status: 200, body: { ...claude, selection: { selected_entries: 5, unrelated: "ignored" } } };
  const result = await call();
  expect(result).toMatchObject({ panel: { selection: { selected_entries: 5 } } });
  expect(JSON.stringify(result)).not.toContain("ignored");
});

it.each(["next_step", "line_steps"])("The reader is asked to update an old board missing %s", async key => {
  read = structuredClone(examples[1]);
  delete (read.body as Record<string, unknown>)[key];
  expect(await call()).toMatchObject({ state: "update-compass" });
});

it("The reader receives the board's unavailable view without losing its state", async () => {
  read = { ...examples[1], body: { ...claude, drift_view: { ...claude.drift_view, state: "unavailable" } } };
  expect(await call()).toMatchObject({ state: "panel", panel: { drift_view: { state: "unavailable" } } });
});

it("The reader receives the explicit no departure signal and cannot retry past a new direction or eligibility block", async () => {
  read = { status: 200, body: { ...examples[12].body, no_departure_cited: true } };
  const { panel, binding } = await call();
  expect(panel).toMatchObject({ no_departure_cited: true });
  const input = { ...target, binding, evidence: departureEvidence(panel as Panel), revision: 1 };
  expect(await call("press", input)).toEqual({ state: "changed" });
  read = { status: 200, body: { ...idle.body, session: { ...claude.session,
    reading_eligibility: { ...claude.session.reading_eligibility, ok: false } } } };
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader gets a zero quiet span separately and no duration for an invalid span", async () => {
  read = idle;
  expect((await call()).panel).not.toHaveProperty("start_to_last_activity_seconds");
  for (const seconds of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    read = { status: 200, body: { ...idle.body, running_for_seconds: null, start_to_last_activity_seconds: seconds } };
    const { panel } = await call();
    expect(panel).toMatchObject({ running_for_seconds: null });
    expect(panel).toHaveProperty("start_to_last_activity_seconds", seconds === 0 ? 0 : null);
  }
});

// The four identical keep_goal offers from spacedock-dev/compass 7258579a7.
// Keep the older pinned replies intact for coverage without the extension.
const offer = JSON.parse(readFileSync(new URL("./fixtures/keep-goal.json", import.meta.url), "utf8"));
const withKeep = { status: 200, body: { ...examples[12].body, keep_goal: offer } };

async function displayedKeep() {
  read = withKeep;
  const { binding, panel: displayed } = await call();
  expect(displayed).toMatchObject({ keep_goal: offer });
  const panel = structuredClone(withKeep.body);
  read = { status: 200, body: panel };
  const input = { ...target, binding, goal: panel.session.annotation_goal, review: structuredClone(panel.keep_goal) };
  action = { status: 200, body: { ok: true, outcome: "stored", persisted: true } };
  return { input, panel };
}

it("The reader keeps exactly the displayed goal and messages on the verified connection", async () => {
  const { input } = await displayedKeep();
  fake.requests.length = 0;
  expect(await call("keep", input)).toEqual({ state: "kept" });
  expect(fake.requests.map(r => r.path)).toEqual(["/api/health", examples[12].path, "/api/health", "/api/annotate"]);
  expect(new Set(fake.requests.map(r => r.socket)).size).toBe(1);
  expect(posts()).toEqual([["/api/annotate", input.review.request]]);
});

it("The reader cannot keep a changed review, even a new message at the same time", async () => {
  const { input, panel } = await displayedKeep();
  const { request, messages: [first] } = panel.keep_goal;
  for (const change of [
    { sentence: "Changed advice." },
    { messages: [{ ...first, text: "Changed" }] },
    { messages: [{ ...first, fact_id: "another" }] },
    { messages: [{ ...first, at: first.at + 1 }], request: { ...request, settle_through: first.at + 1 } },
    { request: { ...request, paseo_keep: "1".repeat(64) } },
  ]) {
    read = { status: 200, body: { ...panel, keep_goal: { ...panel.keep_goal, ...change } } };
    expect(await call("keep", input)).toEqual({ state: "changed" });
  }
  panel.keep_goal.messages.push({ ...first, fact_id: "tied" });
  panel.drift_view.unsettled_count = 2;
  read = { status: 200, body: panel };
  expect(await call("keep", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader cannot keep after a different goal, revision, board, missing offer or running job", async () => {
  const { input, panel } = await displayedKeep();
  for (const change of [
    { session: { ...panel.session, annotation_goal: "New words" } },
    { session: { ...panel.session, annotation_revision: 2 } },
    { session: { ...panel.session, annotation_goal: null }, draft: codex.draft },
    { goals_off: true }, { annotate: false }, { annotate_unreadable: "offline" },
    { session: { ...panel.session, annotation_goal_unreadable: true } },
    { session: { ...panel.session, annotation_goal_unreadable: null } },
    { drift_view: { ...panel.drift_view, state: "unavailable" } },
    { keep_goal: undefined }, { reading_job: job },
  ]) {
    read = { status: 200, body: { ...panel, ...change } };
    expect(await call("keep", input)).toEqual({ state: "changed" });
  }
  read = withKeep;
  health = { ...health, body: { ...health.body as object, pid: 99 } };
  expect(await call("keep", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader cannot mix Keep goal with edits or skip any part of the review", async () => {
  const { input } = await displayedKeep();
  const { request } = input.review;
  await expect(call("keep", { ...input, goal: " " })).rejects.toThrow();
  for (const change of [{ messages: [] }, { cut: true }, { request: { ...request, goal: "edit" } },
    { request: { ...request, expected_revision: 1.5 } }, { request: { ...request, expected_revision: 0 } },
    { request: { ...request, settle_through: 0 } },
    { request: { ...request, paseo_keep: undefined } }, { request: { ...request, expected_revision: undefined } }]) {
    await expect(call("keep", { ...input, review: { ...input.review, ...change } })).rejects.toThrow();
  }
  expect(posts()).toEqual([]);
});

it("The reader gets the board's Keep refusal message and never mistakes a partial answer for success", async () => {
  const { input } = await displayedKeep();
  const reason = { message: "Read the new message first." };
  for (const [status, change] of [[200, { outcome: "refused" }], [200, { outcome: "unchanged" }],
    [200, { persisted: false }], [200, { ok: false }], [400, {}]] as const) {
    action = { status, body: Object.assign({ ok: true, outcome: "stored", persisted: true, reason }, change) };
    expect(await call("keep", input)).toEqual({ state: "keep-refused", reason: reason.message });
  }
  expect(posts()).toHaveLength(5);
});

it("The reader cannot keep when the connection closes after review", async () => {
  const { input } = await displayedKeep();
  read.close = true;
  expect(await call("keep", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader keeps the ordinary board step when the daemon cannot verify the complete Keep offer", async () => {
  const { input, panel } = await displayedKeep();
  for (const change of [
    { keep_goal: { ...panel.keep_goal, sentence: "" } },
    { keep_goal: { ...panel.keep_goal, cut: true } },
    { drift_view: { ...panel.drift_view, unsettled_count: 2 } },
    { keep_goal: { ...panel.keep_goal, request: { ...input.review.request, goal: "extra" } } },
  ]) {
    read = { status: 200, body: { ...panel, ...change } };
    const result = await call();
    expect(result.panel).toMatchObject({ next_step: panel.next_step });
    expect(result.panel).not.toHaveProperty("keep_goal");
    expect(await call("keep", input)).toEqual({ state: "changed" });
  }
  expect(posts()).toEqual([]);
});

it.each([null, "true"])("The reader still gets the session when the optional explanation flag is %j", async flag => {
  read = { status: 200, body: { ...examples[12].body, no_departure_cited: flag } };
  const result = await call();
  expect(result.state).toBe("panel");
  expect(result.panel).not.toHaveProperty("no_departure_cited", flag);
});

it("The reader spends no check when a fresh read cannot confirm a saved retry beside Edit", async () => {
  const p = structuredClone(examples[12].body);
  Object.assign(p.drift_view, { unsettled: false, unsettled_count: 0 });
  p.drift_view.analysis.reasons = ["line-not-shown-by-a-check"];
  p.next_step = { control: "goal-editor", sentence: "Edit your goal." };
  read = { status: 200, body: p };
  const input = await bound();
  for (const change of [
    { session: { ...p.session, reading_eligibility: null } },
    { session: { ...p.session, annotation_goal: " " } },
    { drift_view: { ...p.drift_view, unsettled: undefined } },
    { drift_view: { ...p.drift_view, unsettled_count: undefined } },
    { drift_view: { ...p.drift_view, analysis: null } },
    { drift_view: { ...p.drift_view, unsettled: undefined, unsettled_count: undefined, analysis: undefined } },
  ]) {
    read = { status: 200, body: { ...p, ...change } };
    expect(await call("press", input)).toEqual({ state: "changed" });
  }
  expect(posts()).toEqual([]);
  read = { status: 200, body: p };
  expect(await call("press", input)).toMatchObject({ state: "running" });
  expect(posts()).toHaveLength(1);
});

it("The reader cannot pay for a stale check until a later message is settled", async () => {
  const p = structuredClone(examples[12].body);
  p.next_step = examples[11].body.next_step;
  p.drift_view.stale = { kind: "work", before: p.checked_at };
  Object.assign(p.drift_view, { unsettled: false, unsettled_count: 0 });
  read = { status: 200, body: p };
  const input = await bound();
  for (const change of [{ unsettled: true }, { unsettled_count: 1 }]) {
    read = { status: 200, body: { ...p, drift_view: { ...p.drift_view, ...change } } };
    expect(await call("press", input)).toEqual({ state: "changed" });
  }
  expect(posts()).toEqual([]);
  read = { status: 200, body: p };
  expect(await call("press", input)).toMatchObject({ state: "running" });
  expect(posts()).toHaveLength(1);
});

it("The reader receives no blank or non-text Keep refusal reason", async () => {
  const { input } = await displayedKeep();
  for (const message of ["  ", 42]) {
    action = { status: 200, body: { ok: false, outcome: "refused", reason: { message } } };
    expect(await call("keep", input)).toEqual({ state: "keep-refused", reason: undefined });
  }
});

it("The reader receives the daily retry time from a fresh read or a refused check", async () => {
  const retry_at = 1900000000;
  const input = await bound();
  read = { status: 200, body: { ...claude, reading_reason: "daily-cap", retry_at } };
  expect(await call("press", input)).toEqual({ state: "daily-cap", retry_at });
  expect(posts()).toHaveLength(0);
  read = { status: 200, body: claude };
  const limit = { reason: "daily-cap", retry_at };
  for (const body of [limit, { reading: limit, retry_at: 1 }]) {
    action = { status: 429, body };
    expect(await call("press", input)).toEqual({ state: "daily-cap", retry_at });
  }
});

it.each([0, -1, 8.64e12 + 1])("The reader receives no invalid retry time (%s) from the panel or a refused press", async retry_at => {
  read = { status: 200, body: { ...claude, reading_reason: "daily-cap", retry_at } };
  const result = await call();
  expect(result.panel).toMatchObject({ reading_reason: "daily-cap" });
  expect(result.panel).not.toHaveProperty("retry_at", retry_at);
  read = idle;
  action = { status: 429, body: { reading: { reason: "daily-cap", retry_at } } };
  expect(await call("press", await bound())).toEqual({ state: "daily-cap" });
});

it("The reader receives no daily retry time when AI use is paused", async () => {
  read = { status: 200, body: { ...claude, reading_reason: "model-calls-paused", retry_at: 1900000000 } };
  expect(await call("press", await bound())).toEqual({ state: "model-calls-paused" });
});

it("The reader receives no unrelated retry time when the nested daily limit omits it", async () => {
  action = { status: 429, body: { reading: { reason: "daily-cap" }, retry_at: 1900000000 } };
  expect(await call("press", await bound())).toEqual({ state: "daily-cap" });
});

it("The reader gets optional board explanations and action kinds through the daemon", async () => {
  const additions = { goal_messages_only: true, explanation: "Only messages.",
    next_step: { kind: "name-result", sentence: "Name a result.", control: "goal-editor" },
    drift_view: { ...claude.drift_view, estimate: { source: "live", source_line: "Live source.", reasons: ["failed-check"] } } };
  read = { status: 200, body: { ...idle.body, ...additions } };
  expect((await call()).panel).toMatchObject(additions);
});

it("The reader cannot start a first check after the board withdraws the offer", async () => {
  const body = { ...idle.body, drift_view: { ...claude.drift_view, reading: false, pill: null } };
  read = { status: 200, body: { ...body,
    next_step: { kind: "check-progress", control: null, sentence: "Read the record." } } };
  const input = await bound();
  read = { status: 200, body: { ...body, next_step: { kind: "wait", control: null, sentence: "Unavailable in this build." } } };
  expect(await call("press", input)).toEqual({ state: "changed" });
  expect(posts()).toEqual([]);
});

it("The reader can tell when the estimate raised the monitor level", async () => {
  const live_monitor = { level: { level: "high", floor_applied: true } };
  read = { status: 200, body: { ...idle.body, live_monitor } };
  expect((await call()).panel).toMatchObject({ live_monitor });
});

it("The reader keeps the board step when optional explanations and sources are malformed", async () => {
  read = { status: 200, body: { ...idle.body, goal_messages_only: "yes", explanation: 42,
    next_step: { kind: false, sentence: "Review the result.", control: null },
    live_monitor: { level: { level: "high", reason: [], floor_applied: "yes" } },
    drift_view: { ...claude.drift_view, goal_messages_only: 1,
      estimate: { source: "live", source_line: {}, reasons: ["failed-check", null] } } } };
  expect((await call()).panel).toMatchObject({
    goal_messages_only: undefined, explanation: undefined,
    next_step: { kind: undefined, sentence: "Review the result." },
    live_monitor: { level: { reason: undefined, floor_applied: undefined } },
    drift_view: { goal_messages_only: undefined,
      estimate: { source: "live", source_line: undefined, reasons: undefined } },
  });
});

it("The reader gets the fallback when the board explanation is blank", async () => {
  read = { status: 200, body: { ...idle.body, explanation: "  " } };
  expect((await call()).panel).toMatchObject({ explanation: undefined });
});

it.each([false, true])("The reader gets only the selected first refusal until all gates pass (high monitor %s)", async monitor => {
  const body = { ...idle.body, checked_at: null, revision_read: null,
    drift_view: { ...claude.drift_view, reading: false, analysis: null, lines: [],
      pill: monitor ? { source: "monitor", level: "high", so_far: true } : null,
      estimate: monitor ? { source: "monitor", level: "high" } : null } };
  for (const sentence of [
    "Progress checks are unavailable in this build because the required accuracy check has not been recorded. It waits on a later release. Nothing in this panel lifts it.",
    "Reading availability has not been read, so no reading can be offered. Compass asks again with the next update.",
  ]) {
    read = { status: 200, body: { ...body,
      session: { ...claude.session, reading_eligibility: { ok: false, reason: null, until: null, sentence } },
      next_step: { kind: "wait", control: null, sentence } } };
    const snapshot = await call() as Snapshot;
    expect(project(snapshot, target, "Alpha")).toMatchObject({ session: { blocked: { reason: sentence, next: "" } } });
    expect(await call("press", await bound())).toEqual({ state: "changed" });
    expect(posts()).toEqual([]);
  }
  // The route clears the expired hold when every gate passes.
  read = { status: 200, body: { ...body, next_step: { kind: "check-progress", control: null,
    sentence: "Check progress to read the record against your goal." } } };
  expect(project(await call() as Snapshot, target, "Alpha")).toMatchObject({ session: { blocked: undefined } });
  await call("press", await bound());
  expect(posts()).toHaveLength(1);
});

it("The reader cannot register a departure with an empty key even when the displayed evidence matches", async () => {
  const body = structuredClone(checkedClaude.body);
  body.drift_view.departures = [""];
  body.drift_view.lines[0].key = "";
  read = { status: 200, body };
  const input = { ...await bound(), checked_at: body.checked_at, text: "Fix this" };
  expect(await call("register", input)).toEqual({ state: "out-of-date" });
  expect(posts()).toEqual([]);
});
