import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import contribute from "../index.server";
import { board, type Reply } from "./board";

// spacedock-dev/compass be4a48eb14e5fcf169450676e07501ced67a1042
const source = readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url));
const examples = JSON.parse(source.toString());
const claude = examples[1].body;
const codex = examples[2].body;
const job = claude.reading_job;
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
let health: Reply;
let turns: (event: { agent: typeof agents[number] }) => Promise<void>;
let unload: () => void;
const handlers = new Map<string, { contract: Contract; handler: Handler }>();
function start() {
  handlers.clear();
  unload = contribute({
    handle(contract: Contract, handler: Handler) { handlers.set(contract.name, { contract, handler }); },
    addHook(_name: string, handler: typeof turns) { turns = handler; return () => {}; },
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
  fake.answer = path => path === "/api/health" ? health : path.startsWith("/api/paseo/") ? read : action;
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

it("The reader gets the ten pinned board answers, including the two forbidden query refusals", async () => {
  expect(createHash("sha256").update(source).digest("hex")).toBe("454406961822670e28952fa98cd61cb70d0bbd539bc952199529ae9bffcd756b");
  expect(examples).toHaveLength(10);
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
    else if (!batch) expect(result).toMatchObject({ state: "panel", panel: example.body, port: fake.port });
    else expect(result).toEqual({ state: "badges", checks: example.body.checks.map(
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
it.each([
  [agent("other"), "unsupported-provider"], [agent("claude", null), "starting"],
  [agent("claude", "sid&all=1"), "invalid-request"], [agent("claude", "id", "a", "other"), "not-found"],
])("The reader gets a local answer for %j", async (snapshot, state) => {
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
  for (const version of ["3.7.1", "3.6.999", undefined, "garbage"]) {
    newer.answer = () => ({ status: 200, body: { ok: true, port: newer.port, version } });
    expect(await call()).toEqual({ state: "update-compass" });
  }
  expect(newer.requests.every(r => r.path === "/api/health")).toBe(true);
});
it.each([
  [403, null, "forbidden"], [404, null, "update-compass"], [200, {}, "update-compass"],
  [200, { contract_version: 1 }, "update-compass"], [409, { contract_version: 2 }, "update-plugin"],
  [503, null, "unavailable"],
] as const)("The reader sees one refusal for %i %j", async (status, body, state) => {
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

it("The reader starts one job with the board key, route and displayed revision", async () => {
  const input = await bound();
  expect(await call("press", input)).toEqual({ state: "running", job, notice: job.notice });
  expect(posts()).toEqual([["/api/reading", { harness: "claude", sid: "4a1c9e7d", provider: "claude",
    model: claude.reading_route.model, press: true, observer_model: 1, expected_revision: 1 }]]);
});
it("The reader adopts exactly the Codex draft, even on a different check provider", async () => {
  agents = [agent("codex", codex.session.sid)];
  for (const provider of ["codex", "claude"]) {
    read = { status: 200, body: { ...codex, reading_route: { ...codex.reading_route, provider } } };
    expect((await call("press", { ...await bound(), revision: 0, adopt: true })).state).toBe("running");
    expect(posts().at(-1)).toEqual(["/api/reading", {
      harness: "codex", sid: codex.session.sid, press: true, observer_model: 1, expected_revision: 0,
      provider, ...(provider === "claude" && { model: codex.reading_route.model }),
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
it.each([
  [403, null, "forbidden"], [400, null, "invalid-request"],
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
  [200, { reason: "withheld", withheld: "busy" }, "failed"],
  [200, { reason: "no annotated session by that name" }, "not-found"],
  [202, { ok: true }, "failed"], [503, { reason: "private data" }, "failed"],
] as const)("The reader sees %s %j without a second press", async (status, body, state) => {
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
  action = { status: 202, body: { ok: true, cancelling: true } };
  expect(await call("cancel", input)).toEqual({ state: "cancelling" });
  expect(posts()).toEqual([["/api/reading/cancel", { harness: "claude", sid: "4a1c9e7d",
    job: job.id, press: true, observer_model: 1 }]]);
  action = { status: 409, body: { reason: "not-running" } };
  expect((await call("cancel", input)).state).toBe("not-running");
  expect(fake.requests.at(-1)?.path).toBe(examples[1].path);
});
it.each([
  ["stored", true, 2, 2, "saved"], ["unchanged", true, 1, 1, "saved"],
  ["refused", false, null, 2, "revision-changed"], ["unreadable", false, null, 1, "save-refused"],
  ["stored", false, 2, 1, "save-refused"], ["stored", true, null, 1, "save-refused"],
  ["refused", true, 2, 1, "save-refused"],
] as const)("The reader checks the save receipt for %s %s %s at %s", async (outcome, persisted, saved_revision, revision, state) => {
  action = { status: 200, body: { ok: true, outcome, persisted, saved_revision, revision } };
  const result = await call("save", { ...await bound(), goal: "編輯" });
  expect(result.state).toBe(state);
  if (state === "saved") expect(result.revision).toBe(saved_revision);
  if (state === "revision-changed") expect(result.revision).toBe(2);
  expect(posts()).toEqual([["/api/annotate", { harness: "claude", sid: "4a1c9e7d", goal: "編輯", expected_revision: 1 }]]);
});
it("The reader registers the actual Claude words for either copy or insertion", async () => {
  const { binding } = await bound();
  const who = { ...target, binding };
  action = { status: 200, body: { ok: true, parts: ["Follow ", { entry: "a" }, "this"], starter: "Fix" } };
  const result = await call("correction", { ...who, ...clock });
  expect(result).toMatchObject({ state: "correction", parts: ["Follow ", { entry: "a" }, "this"], starter: "Fix" });
  action = { status: 200, body: { ok: true } };
  expect(await call("register", { ...who, text: "Fix this" })).toEqual({ state: "registered" });
  expect(posts()).toEqual([["/api/correction", { harness: "claude", sid: "4a1c9e7d", ...clock }],
    ["/api/correction/copied", { harness: "claude", sid: "4a1c9e7d", text: "Fix this" }]]);
});
it("The reader needs both confirmations for Codex and never receives the board receipt", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  const who = { ...target, binding: (await call()).binding };
  expect((await call("register", who)).state).toBe("registration-refused");
  action = { status: 200, body: { ok: true, parts: ["Check"], copy_receipt: "a".repeat(64) } };
  expect(await call("correction", { ...who, ...clock })).toEqual({ state: "correction", parts: ["Check"] });
  for (const body of [{ ok: true }, { registered: true }, { ok: false }, { ok: true, registered: true }]) {
    action = { status: 200, body };
    expect((await call("register", who)).state).toBe(body.ok && body.registered ? "registered" : "registration-refused");
    expect(posts().at(-1)).toEqual(["/api/correction/copied", { harness: "codex", sid: codex.session.sid, receipt: "a".repeat(64) }]);
  }
});
it.each(["nothing", "too-long"])("The reader sees why a correction was refused (%s)", async reason => {
  action = { status: 200, body: { ok: false, reason } };
  expect(await call("correction", { ...target, binding: (await call()).binding, ...clock })).toEqual({ state: reason });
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
  read = { status: 200, body: { ...claude, reading_job: null } };
  expect((await call()).stopped).toBeUndefined();
});

it("The reader cannot spend against unreadable goals or a missing route", async () => {
  for (const changes of [{ annotate_unreadable: "unreadable" }, { annotate: false }, { reading_route: null },
    { session: { ...claude.session, annotation_goal_unreadable: true } }]) {
    read = { status: 200, body: { ...claude, ...changes } };
    expect((await call("press", await bound())).state).toBe("unavailable");
  }
  expect(posts()).toHaveLength(0);
});

it("The reader cannot cancel a replacement job or reuse a stale correction receipt", async () => {
  const who = { ...target, binding: (await call()).binding };
  expect(await call("cancel", { ...who, job: "different" })).toEqual({ state: "not-running" });
  expect(await call("register", who)).toEqual({ state: "registration-refused" });
  expect(posts()).toHaveLength(0);
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  const next = { ...target, binding: (await call()).binding };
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
  health = { status: 503, body: { ok: true, port: fake.port, version: "3.7.2" } };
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
  read = { status: 200, body: { ...codex, session: { ...codex.session, sid } } };
  expect(await call()).toEqual({ state: "ambiguous" });
});
it("The reader cannot substitute the draft or send an invalid clock", async () => {
  agents = [agent("codex", codex.session.sid)];
  read = examples[2];
  const input = { ...await bound(), revision: 0 };
  expect((await call("press", input)).state).toBe("failed");
  read = { status: 200, body: { ...codex, draft: { ...codex.draft, text: "Changed" } } };
  expect((await call("press", { ...input, adopt: true })).state).toBe("changed");
  const who = { ...target, binding: input.binding };
  for (const utc_offset_minutes of [-961, 961, 1.1]) {
    await expect(call("correction", { ...who, ...clock, utc_offset_minutes })).rejects.toThrow();
  }
  await expect(call("save", { ...input, goal: "x".repeat(1001) })).rejects.toThrow();
  await expect(call("register", { ...who, text: "x".repeat(9701) })).rejects.toThrow();
  expect(posts()).toHaveLength(0);
});
it("The reader never mistakes a refusal for a completed action", async () => {
  const input = await bound();
  const who = { ...target, binding: input.binding };
  for (const status of [403, 503]) {
    action = { status, body: { ok: false } };
    for (const [name, args, fallback] of [
      ["cancel", { ...who, job: job.id }, "failed"],
      ["save", { ...input, goal: "draft" }, "save-refused"],
      ["correction", { ...who, ...clock }, "correction-refused"],
      ["register", { ...who, text: "change" }, "registration-refused"],
    ] as const) {
      expect((await call(name, args)).state).toBe(status === 403 ? "forbidden" : fallback);
    }
  }
});
