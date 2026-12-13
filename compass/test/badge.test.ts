import { readFileSync } from "node:fs";
import { link, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, Fragment } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import contributeClient from "../index.client";
import contributeServer from "../index.server";
import { board } from "./board";

vi.mock("react-native", () => ({
  ActivityIndicator: () => null, View: "View", Text: "Text", ScrollView: "ScrollView", Pressable: "Pressable", TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ProviderIcon: "ProviderIcon", WorkspaceRowBadge: "WorkspaceRowBadge" }));

// The pinned board answer for a stored Claude check. Every item below keeps its shape.
const examples = JSON.parse(readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url), "utf8"));
const stored = examples[3].body.checks[0];
// A checked Codex session whose only finding is departures: no level, nothing missing but the level.
const departureOnly = { ...examples[3].body.checks[1], checked: true, checked_at: stored.checked_at, absence: "departure-only" };
type Item = Record<string, unknown>;
const level = (value: string): Item => ({ ...stored, level: value });
const absent = (absence: string, extra: Item = {}): Item => ({ ...stored, level: null, absence, ...extra });
const outOfDate = (absence = "work"): Item => absent(absence, { out_of_date: true });
const unchecked = absent("not-checked", { checked: false, checked_at: null });

type Contract = { name: string; input: ZodType; output: ZodType };
type Handler = (input: unknown, context: unknown) => Promise<unknown>;
type Badge = { label: string; tone: string; icon: string; accessibilityLabel: string };
type Agent = { id: string; workspaceId: string; provider: string; runtimeInfo: { sessionId: string } };

let home: string;
let fake: Awaited<ReturnType<typeof board>>;
let answers: Map<string, Item>;
let agents: Agent[];
let rpcCalls: string[];
// When each plugin call started and settled, on the test clock.
let starts: number[];
let settles: number[];
let views: ReactTestRenderer[];
let unloadServer: () => void;
let unloadClient: () => void;
let Row: (props: { workspaceId: string }) => unknown;
let registered: Record<string, unknown>;

const handlers = new Map<string, Handler>();
const paseo = { agents: {
  ref: (id: string) => ({ refresh: async () => ({ agent: agents.find(a => a.id === id) }) }),
  list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
} };

// Two sessions in each workspace, keyed by the Claude session id the board echoes.
function workspace(name: string, ...items: Item[]) {
  for (const [i, item] of items.entries()) {
    const id = `${name}-${i}`;
    const session = item.session === departureOnly.session ? departureOnly.session : "claude:" + id;
    const [provider, sessionId] = session.split(":");
    agents.push({ id, workspaceId: name, provider, runtimeInfo: { sessionId } });
    answers.set(session, { ...item, session, ...(item.status === "ok" && { sid: sessionId }) });
  }
}

async function publish(port: number) {
  const file = join(home, "empty-" + port);
  await writeFile(file, "");
  await utimes(file, 10, 10);
  // Only a hard link gets a state name. Never open a state file.
  await link(file, join(home, `compass-${port}.json`));
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "badge-"));
  vi.stubEnv("COMPASS_HOME", home);
  vi.stubEnv("PASEO_COMPASS_HOME", "");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake = await board();
  answers = new Map();
  agents = [];
  rpcCalls = [];
  starts = [];
  settles = [];
  views = [];
  const health = fake.answer("/api/health");
  fake.answer = path => {
    if (!path.startsWith("/api/paseo/checks?")) return health;
    const sessions = new URL(path, fake.url).searchParams.getAll("session");
    return { status: 200, body: { contract_version: 1, checks: sessions.map(s => answers.get(s) ?? { session: s, status: "not-found" }) } };
  };
  await publish(fake.port);
  handlers.clear();
  unloadServer = contributeServer({
    handle(contract: Contract, handler: Handler) {
      handlers.set(contract.name, async (input, context) => contract.output.parse(await handler(contract.input.parse(input), context)));
    },
    addHook: () => () => {},
  } as unknown as PluginServerContext);
  unloadClient = contributeClient({
    addWorkspacePanel: () => () => {},
    addWorkspaceRowBadgeItem(contribution: Record<string, unknown>) {
      registered = contribution;
      Row = contribution.Component as typeof Row;
      return () => {};
    },
    rpc(contract: Contract, input: unknown) {
      rpcCalls.push(contract.name);
      starts.push(Date.now());
      return handlers.get(contract.name)!(input, { paseo }).finally(() => settles.push(Date.now()));
    },
  } as unknown as PluginClientContext) as () => void;
});

afterEach(async () => {
  for (const view of views) act(() => view.unmount());
  unloadClient();
  unloadServer();
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

function mount(...workspaceIds: string[]) {
  let view!: ReactTestRenderer;
  act(() => {
    view = create(createElement(Fragment, null, ...workspaceIds.map(workspaceId =>
      createElement(Row as never, { key: workspaceId, workspaceId, theme: {}, host: { id: "h", label: "h" }, layout: { compact: false, platform: "web" } }))));
  });
  views.push(view);
  return view;
}

// What each row draws: its badge's words and tone, or nothing.
function badges(view: ReactTestRenderer, workspaceIds: string[]) {
  const drawn = view.root.findAll(node => node.type === ("WorkspaceRowBadge" as never));
  const rows = view.root.findAll(node => node.type === (Row as never));
  return Object.fromEntries(workspaceIds.map(id => {
    const row = rows.find(r => r.props.workspaceId === id)!;
    const badge = drawn.find(b => row.findAll(n => n === b).length) ?.props as Badge | undefined;
    return [id, badge ? `${badge.label} (${badge.tone})` : "nothing"];
  }));
}

async function settle(view: ReactTestRenderer, ids: string[], expected: Record<string, string>) {
  await vi.waitFor(() => expect(badges(view, ids)).toEqual(expected), { timeout: 3000 });
}

// The wait between one read settling and the next starting.
function gaps() {
  return starts.slice(1).map((start, i) => start - settles[i]);
}

function stored_reads() {
  return fake.requests.filter(r => r.path.startsWith("/api/paseo/checks?"));
}

it("The reader sees Off course on a workspace with one off-course and one on-track session", async () => {
  workspace("checkout", level("high"), level("none_or_low"));
  workspace("search", level("none_or_low"), unchecked);
  const view = mount("checkout", "search");
  await settle(view, ["checkout", "search"], { checkout: "Off course (danger)", search: "On track (success)" });
  const badge = view.root.findAll(node => node.type === ("WorkspaceRowBadge" as never))[0].props as Badge;
  expect(badge).toMatchObject({ icon: "Compass", accessibilityLabel: "Compass: Off course" });
  expect(registered).toMatchObject({ id: "compass", title: "Compass", icon: "Compass" });
});

it.each([
  ["The reader sees Off course when Slightly off course meets out of date", [level("medium"), outOfDate()], "Off course (danger)"],
  ["The reader sees Off course when Way off course meets on track", [level("extreme"), level("none_or_low")], "Off course (danger)"],
  ["The reader sees Out of date when out of date meets on track", [level("none_or_low"), outOfDate("intent")], "Out of date (warning)"],
  ["The reader sees Out of date for a withdrawn check", [outOfDate("withdrawn"), unchecked], "Out of date (warning)"],
  ["The reader sees Out of date, not a level, for a stale check", [{ ...level("high"), absence: "work", out_of_date: true }], "Out of date (warning)"],
  ["The reader sees On track when the only level is on track", [level("none_or_low"), absent("cant-tell")], "On track (success)"],
  ["The reader sees no badge for a workspace with no stored check", [unchecked, unchecked], "nothing"],
  ["The reader sees no badge for a check that can't tell", [absent("cant-tell")], "nothing"],
  ["The reader sees no badge for a Codex session with departures only", [departureOnly], "nothing"],
  ["The reader sees no badge for a withheld check, even with a level beside it", [absent("withheld"), { ...level("high"), absence: "withheld" }], "nothing"],
  ["The reader sees no badge for Too early to tell or an unknown level", [level("not_enough"), level("someday")], "nothing"],
  ["The reader sees no badge for an unchecked session the board calls out of date", [{ ...unchecked, out_of_date: true }], "nothing"],
  ["The reader sees no badge for sessions Compass cannot match", [{ session: "x", status: "ambiguous" }, { session: "y", status: "unavailable" }], "nothing"],
])("%s", async (_case, items, expected) => {
  workspace("w", ...(items as Item[]));
  // A drawn badge on a second row from the same reply rules out an empty first render.
  workspace("ref", level("high"));
  const view = mount("w", "ref");
  await settle(view, ["w", "ref"], { w: expected, ref: "Off course (danger)" });
  expect(stored_reads()).toHaveLength(1);
});

it("The reader's ten workspace rows share one stored read every 30 seconds and never a check", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const ids = Array.from({ length: 10 }, (_, i) => "ws" + i);
  for (const id of ids) workspace(id, level("high"), level("none_or_low"));
  const view = mount(...ids.slice(0, 9));
  await vi.waitFor(() => expect(stored_reads()).toHaveLength(1));
  await settle(view, ids.slice(0, 9), Object.fromEntries(ids.slice(0, 9).map(id => [id, "Off course (danger)"])));

  // A row mounted mid-interval draws the shared answer and adds no read.
  await vi.advanceTimersByTimeAsync(15000);
  const late = mount("ws9");
  await settle(late, ["ws9"], { ws9: "Off course (danger)" });
  expect(rpcCalls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(15000);
  await vi.waitFor(() => expect(settles).toHaveLength(2));
  await vi.advanceTimersByTimeAsync(30000);
  await vi.waitFor(() => expect(settles).toHaveLength(3));
  expect(gaps()).toEqual([30000, 30000]);

  expect(rpcCalls).toEqual(["badges", "badges", "badges"]);
  expect(stored_reads().every(r => r.path.split("session=").length - 1 === 20)).toBe(true);
  expect(fake.requests.map(r => r.method + " " + r.path.split("?")[0])).toEqual(
    Array(3).fill(["GET /api/health", "GET /api/paseo/checks"]).flat());
});

it("The reader's badges stop reading when no row is shown and catch up when one returns", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  workspace("w", level("none_or_low"));
  const first = mount("w");
  await settle(first, ["w"], { w: "On track (success)" });
  act(() => first.unmount());
  views = [];

  // A row back within 30 seconds of the read draws it and waits out the interval.
  await vi.advanceTimersByTimeAsync(10000);
  const soon = mount("w");
  expect(badges(soon, ["w"])).toEqual({ w: "On track (success)" });
  await vi.advanceTimersByTimeAsync(25000);
  await vi.waitFor(() => expect(settles).toHaveLength(2));
  expect(gaps()).toEqual([30000]);
  act(() => soon.unmount());
  views = [];
  await vi.advanceTimersByTimeAsync(90000);
  expect(rpcCalls).toHaveLength(2);

  // The answer is over 30 seconds old, so a returning row reads at once.
  answers.set("claude:w-0", { ...answers.get("claude:w-0"), level: "high" });
  const mountedAt = Date.now();
  const again = mount("w");
  expect(badges(again, ["w"])).toEqual({ w: "On track (success)" });
  await vi.advanceTimersByTimeAsync(0);
  expect(starts.at(-1)).toBe(mountedAt);
  await settle(again, ["w"], { w: "Off course (danger)" });
  expect(rpcCalls).toHaveLength(3);

  // Plugin cleanup ends the shared poll even with rows still mounted.
  unloadClient();
  unloadClient = () => {};
  await vi.advanceTimersByTimeAsync(120000);
  expect(rpcCalls).toHaveLength(3);
});

it("The reader sees no badge while Compass cannot answer, and it returns on the next good read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  workspace("w", level("high"));
  const view = mount("w");
  await settle(view, ["w"], { w: "Off course (danger)" });
  const answer = fake.answer;
  fake.answer = path => path.startsWith("/api/paseo/checks?") ? { status: 503, body: { contract_version: 1 } } : answer(path);
  await vi.advanceTimersByTimeAsync(30000);
  await settle(view, ["w"], { w: "nothing" });
  fake.answer = answer;
  await vi.advanceTimersByTimeAsync(30000);
  await settle(view, ["w"], { w: "Off course (danger)" });
});

it("The reader sees no badge when the plugin call itself fails", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  workspace("w", level("high"));
  const view = mount("w");
  await settle(view, ["w"], { w: "Off course (danger)" });
  const handler = handlers.get("badges")!;
  handlers.set("badges", async () => { throw new Error("daemon restarted"); });
  await vi.advanceTimersByTimeAsync(30000);
  await settle(view, ["w"], { w: "nothing" });
  handlers.set("badges", handler);
  await vi.advanceTimersByTimeAsync(30000);
  await settle(view, ["w"], { w: "Off course (danger)" });
});

// Hold every badge read until the test lets it finish.
function hold() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const handler = handlers.get("badges")!;
  handlers.set("badges", async (input, context) => {
    await gate;
    return handler(input, context);
  });
  return release;
}

it("The reader's row opened during a read shares that read and its poll", async () => {
  const release = hold();
  workspace("a", level("high"));
  workspace("b", level("none_or_low"));
  const a = mount("a");
  await vi.advanceTimersByTimeAsync(1);
  const b = mount("b");
  await vi.advanceTimersByTimeAsync(1);
  expect(rpcCalls).toHaveLength(1);
  release();
  await settle(a, ["a"], { a: "Off course (danger)" });
  await settle(b, ["b"], { b: "On track (success)" });
  await vi.advanceTimersByTimeAsync(30000);
  await vi.waitFor(() => expect(settles).toHaveLength(2));
  expect(rpcCalls).toHaveLength(2);
});

it("The reader who hides the last row during a read starts no further poll", async () => {
  const release = hold();
  workspace("a", level("high"));
  const a = mount("a");
  await vi.advanceTimersByTimeAsync(1);
  act(() => a.unmount());
  views = [];
  release();
  await vi.waitFor(() => expect(settles).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(90000);
  expect(rpcCalls).toHaveLength(1);
});

it("The reader still gets updates on one row after closing another", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  workspace("a", level("high"));
  workspace("b", level("none_or_low"));
  const a = mount("a");
  const b = mount("b");
  await settle(b, ["b"], { b: "On track (success)" });
  act(() => a.unmount());
  views = [b];
  answers.set("claude:b-0", { ...answers.get("claude:b-0"), level: "high" });
  await vi.advanceTimersByTimeAsync(30000);
  await settle(b, ["b"], { b: "Off course (danger)" });
  expect(rpcCalls).toHaveLength(2);
});

it("The reader sees no late answer and no further poll after cleanup during a read", async () => {
  const release = hold();
  workspace("a", level("high"));
  const a = mount("a");
  await vi.advanceTimersByTimeAsync(1);
  unloadClient();
  unloadClient = () => {};
  release();
  await vi.waitFor(() => expect(settles).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(90000);
  expect(badges(a, ["a"])).toEqual({ a: "nothing" });
  expect(rpcCalls).toHaveLength(1);
});

it("The reader's row shown after cleanup makes no read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  workspace("a", level("high"));
  unloadClient();
  unloadClient = () => {};
  const a = mount("a");
  await vi.advanceTimersByTimeAsync(90000);
  expect(badges(a, ["a"])).toEqual({ a: "nothing" });
  expect(rpcCalls).toHaveLength(0);
});
