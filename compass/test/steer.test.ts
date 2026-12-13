import { readFileSync } from "node:fs";
import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompassPanel } from "../client/data";
import contribute from "../index.server";
import type { Panel, PanelEvent } from "../shared/compass";
import { board } from "./board";

const examples = JSON.parse(readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url), "utf8"));
const target = { workspaceId: "demo", agentId: "offscreen" };
const note = "In the composer below. Edit it if you like, then send. Nothing is sent until you do.";
const sent = "Sent. Give the agent a turn, then check progress again.";
const refusal = "Compass could not record the copy. Your clipboard and composer are unchanged.";
const starter = "Please keep the payment API unchanged.";
const receipt = "c".repeat(64);
const clipboard = vi.fn();
const toast = { show: vi.fn(), error: vi.fn() };
const composer = { insertText: vi.fn(), focus: vi.fn(), prompt: "Saved draft" };
const composers = vi.fn();
const refetch = vi.fn();
const send = vi.fn();
const agentRef = vi.fn();
let host: object;
let view: ReactTestRenderer;
let push: (next: PanelEvent) => void;
let panel: Panel;
let snapshot: Extract<PanelEvent, { state: "panel" }>;
let fake: Awaited<ReturnType<typeof board>>;
let correction: object, registered: object;
let visible: boolean;
const pending: Promise<unknown>[] = [];
type Contract = { name: string; input: ZodType; output: ZodType };
const rpc = new Map<string, (input: object) => Promise<unknown>>();

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator", View: "View", Text: "Text", ScrollView: "ScrollView",
  Pressable: "Pressable", TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon", ProviderIcon: "ProviderIcon", copyText: (text: string) => clipboard(text), useToast: () => toast,
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useWorkspaceLayout: () => ({ focused: undefined, visible }),
  useAgent: () => ({ title: "Demo", provider: panel.session.harness, status: "idle" }),
  useSubscription: (_contract: unknown, _input: object, receive: typeof push) => {
    push = receive;
    return { status: "live" };
  },
  useRpc: ({ name }: Contract) => rpc.get(name),
  usePaseo: () => host,
  useComposers: (selector: object) => composers(selector),
}));

function tail(seq = 20) {
  return { agentId: target.agentId, epoch: "a", window: { maxSeq: seq }, endCursor: { epoch: "a", seq }, entries: [] };
}
function row(type: string, seqStart: number) {
  return { seqStart, seqEnd: seqStart, item: { type } };
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  visible = true;
  clipboard.mockResolvedValue(undefined);
  composers.mockReturnValue([composer]);
  composer.focus.mockResolvedValue(undefined);
  refetch.mockResolvedValue(tail());
  agentRef.mockReturnValue({ timeline: { refetch }, send });
  host = { agents: { ref: agentRef } };
  correction = { ok: true, starter, parts: ["Keep", { entry: "private" }, " the API."], copy_receipt: receipt };
  registered = { ok: true, registered: true };
  fake = await board();
  const health = fake.answer("/api/health");
  fake.answer = path => path === "/api/health" ? health : {
    status: 200, body: path === "/api/correction" ? correction : path === "/api/correction/copied" ? registered : panel,
  };
  const home = await mkdtemp(join(tmpdir(), "steer-"));
  vi.stubEnv("PASEO_COMPASS_HOME", home);
  await writeFile(join(home, "empty"), "");
  await link(join(home, "empty"), join(home, `compass-${fake.port}.json`));
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => ({ agent: {
    id, workspaceId: target.workspaceId, provider: panel.session.harness,
    runtimeInfo: { sessionId: panel.session.resume_id ?? panel.session.sid },
  } }) }) } };
  const unload = contribute({
    addHook: () => () => {},
    handle(contract: Contract, handler: (input: unknown, context: object) => Promise<unknown>) {
      rpc.set(contract.name, input => {
        const call = handler(contract.input.parse(input), { paseo }).then(answer => contract.output.parse(answer));
        pending.push(call);
        return call;
      });
    },
  } as unknown as PluginServerContext);
  return async () => {
    unload();
    await rm(home, { recursive: true, force: true });
  };
});
afterEach(() => {
  if (view) act(() => view.unmount());
  expect(send).not.toHaveBeenCalled();
  pending.length = 0;
  vi.useRealTimers();
});

async function settle() {
  await act(async () => { while (pending.length) await pending.shift(); });
}
async function display(compact = false) {
  const element = createElement(CompassPanel, {
    workspaceId: target.workspaceId, theme: { colors: {} }, layout: { compact },
    tab: { state: target, setTitle: vi.fn(), setState: vi.fn() },
  } as unknown as PluginWorkspacePanelProps);
  act(() => {
    if (view?.toJSON()) view.update(element);
    else view = create(element);
  });
  if (visible) act(() => push(snapshot));
  await settle();
}
async function open(provider = "claude", compact = false, departure = true) {
  panel = structuredClone(examples[provider === "claude" ? 1 : 11].body);
  panel.reading_job = null;
  panel.drift_view.stale = null;
  if (departure) {
    panel.drift_view.pill = { source: "analysis", level: "high", so_far: false };
    panel.drift_view.departures = ["goal"];
    panel.drift_view.lines = [{ key: "goal", clause: "Keep the payment API", state: "departs" }];
  }
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  await display(compact);
}
function text() {
  return view.root.findAll(n => String(n.type) === "Text").map(n => n.props.children).join(" ");
}
function button(accessibilityLabel: string) {
  return view.root.findByProps({ accessibilityRole: "button", accessibilityLabel }).props;
}
function posts(path = "/api/correction/copied") {
  return fake.requests.filter(r => r.path === path).map(r => JSON.parse(r.raw));
}
async function press(label: string) {
  const control = button(label);
  expect(control.disabled).toBe(false);
  act(() => { void control.onPress(); });
  await settle();
}

for (const provider of ["claude", "codex"]) {
  for (const label of ["Put in composer", "Copy"]) {
    it(`The reader can use ${label} once per press for ${provider} over a file tab`, async () => {
      const compact = provider === "codex";
      await open(provider, compact);
      act(() => push(snapshot));
      await settle();
      const key = { harness: provider, sid: panel.session.sid };
      expect(posts("/api/correction")).toEqual([{ ...key, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        utc_offset_minutes: 0 - new Date().getTimezoneOffset() }]);
      expect(text()).toContain(starter);
      expect(text()).toContain("You edit and send it. Compass never sends a message to the agent.");
      expect(posts()).toEqual([]);
      const click = button(label).onPress;
      act(() => { void click(); void click(); });
      expect(button("Copy").disabled).toBe(true);
      expect(button("Put in composer").disabled).toBe(true);
      expect(clipboard).not.toHaveBeenCalled();
      expect(composer.insertText).not.toHaveBeenCalled();
      await settle();
      expect(posts()).toEqual([{ ...key, ...(compact ? { receipt } : { text: starter }) }]);
      if (label === "Copy") {
        expect(clipboard.mock.calls).toEqual([[starter]]);
        expect(toast.show).toHaveBeenCalledWith("Copied the suggested message");
        expect(composer.insertText).not.toHaveBeenCalled();
        expect(refetch).not.toHaveBeenCalled();
        expect(text()).not.toContain(note);
      } else {
        expect(composers).toHaveBeenCalledWith({ agentId: target.agentId });
        expect(composer.insertText.mock.calls).toEqual([[starter]]);
        expect(composer.focus).toHaveBeenCalledTimes(compact ? 0 : 1);
        expect(clipboard).not.toHaveBeenCalled();
        expect(text()).toContain(note);
      }
    });
    it.each([{ ok: true }, { ok: false, registered: true }])(
      `The reader keeps both destinations unchanged when ${provider} refuses ${label} (%j)`, async body => {
        registered = body;
        await open(provider);
        await press(label);
        expect(posts()).toHaveLength(1);
        expect(text()).toContain(refusal);
        expect(clipboard).not.toHaveBeenCalled();
        expect(composer.insertText).not.toHaveBeenCalled();
        expect(button("Refresh").disabled).toBe(false);
        await press("Refresh");
        expect(posts()).toHaveLength(1);
        expect(text()).not.toContain(refusal);
      });
  }
}

it("The reader gets only the board's text when there is no starter or composer", async () => {
  composers.mockReturnValue([]);
  correction = { ok: true, parts: ["Keep", { entry: "private" }, " the API."] };
  await open();
  expect(button("Put in composer").disabled).toBe(true);
  expect(text()).toContain("Keep the API.");
  await press("Copy");
  expect(clipboard.mock.calls).toEqual([["Keep the API."]]);
  expect(posts()[0].text).toBe("Keep the API.");
});
it("The reader sees no correction request without a departure", async () => {
  await open("claude", false, false);
  expect(text()).not.toContain("Steer back");
  expect(posts("/api/correction")).toEqual([]);
});
it.each([{ ok: false, reason: "nothing" }, { ok: true, parts: ["   ", { entry: "private" }] }])(
  "The reader sees no buttons for an unusable correction (%j)", async body => {
    correction = body;
    await open();
    expect(posts("/api/correction")).toHaveLength(1);
    expect(text()).not.toMatch(/Put in composer|Copy/);
  });
it("The reader cannot register a draft after another reader saved a goal", async () => {
  await open();
  panel.session.annotation_revision = 2;
  await press("Copy");
  expect(posts()).toEqual([]);
  expect(clipboard).not.toHaveBeenCalled();
  expect(text()).toContain(refusal);
});
it.each(["Put in composer", "Copy"])("The reader ignores a late registration for %s after changing checks", async label => {
  await open();
  act(() => { void button(label).onPress(); });
  act(() => push({ ...snapshot, panel: { ...panel, checked_at: 9999 } }));
  await settle();
  expect(composer.insertText).not.toHaveBeenCalled();
  expect(clipboard).not.toHaveBeenCalled();
  expect(text()).not.toContain(note);
});
it("The reader knows insertion succeeded even if the host cannot focus the tab", async () => {
  composer.focus.mockRejectedValue(new Error("unavailable"));
  await open();
  await press("Put in composer");
  expect(text()).toContain(note);
  expect(posts()).toHaveLength(1);
});
it("The reader sees a clipboard failure without a false copy confirmation", async () => {
  clipboard.mockRejectedValue(new Error("denied"));
  await open();
  await press("Copy");
  expect(toast.show).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalled();
  expect(posts()).toHaveLength(1);
});
it("The reader sees Sent only for this agent's next user message, even after closing the phone overlay", async () => {
  await open("codex", true);
  vi.useFakeTimers();
  await press("Put in composer");
  expect(text()).toContain(note);
  expect(agentRef).toHaveBeenCalledWith(target.agentId);
  expect(refetch).toHaveBeenCalledWith(expect.objectContaining({ direction: "tail", limit: 1 }));
  visible = false;
  await display(true);
  const calls = refetch.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(refetch).toHaveBeenCalledTimes(calls);
  visible = true;
  refetch.mockResolvedValueOnce({ ...tail(21), entries: [row("user_message", 20), row("assistant_message", 21)] });
  await display(true);
  expect(text()).toContain(note);
  expect(refetch).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "after", cursor: { epoch: "a", seq: 20 } }));
  for (const change of [{ agentId: "other" }, { epoch: "replacement" }, { reset: true }, { error: "offline" }]) {
    refetch.mockResolvedValueOnce({ ...tail(22), entries: [row("user_message", 22)], ...change });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(text()).toContain(note);
    expect(refetch).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { epoch: "a", seq: 21 } }));
  }
  refetch.mockResolvedValue({ ...tail(23), entries: [row("user_message", 22), row("assistant_message", 23)] });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(text()).toContain(sent);
  expect(text()).not.toContain(note);
  const done = refetch.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(refetch).toHaveBeenCalledTimes(done);
  expect(posts()).toHaveLength(1);
});

it("The reader cannot register a superseded check even if the goal stays the same", async () => {
  await open("codex");
  panel.checked_at = 9999;
  await press("Put in composer");
  expect(posts()).toEqual([]);
  expect(composer.insertText).not.toHaveBeenCalled();
  expect(text()).toContain(refusal);
});

it("The reader sees a host insertion error separately from a board refusal", async () => {
  composer.insertText.mockImplementation(() => { throw new Error("read only"); });
  await open();
  await press("Put in composer");
  expect(toast.error).toHaveBeenCalledWith("Paseo couldn't put the message in the composer.");
  expect(text()).not.toContain(refusal);
  expect(text()).not.toContain(note);
  expect(composer.focus).not.toHaveBeenCalled();
});

it("The reader gets a draft without a false Sent if the initial timeline is unavailable", async () => {
  refetch.mockResolvedValueOnce({ ...tail(), error: "offline" })
    .mockResolvedValue({ ...tail(21), entries: [row("user_message", 21)] });
  await open();
  await press("Put in composer");
  expect(text()).toContain(note);
  expect(refetch).toHaveBeenCalledOnce();
});

it("The reader cannot insert into a closed panel while waiting for the timeline", async () => {
  let resolve!: (value: ReturnType<typeof tail>) => void;
  refetch.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await open();
  await press("Put in composer");
  expect(refetch).toHaveBeenCalledOnce();
  visible = false;
  await display();
  resolve(tail());
  await settle();
  expect(composer.insertText).not.toHaveBeenCalled();
});

it("The reader never sees an oversized correction, including on Codex", async () => {
  correction = { ok: true, parts: ["x".repeat(9701)], copy_receipt: receipt };
  await open("codex");
  expect(text()).not.toContain("Put in composer");
  expect(text()).not.toContain("Steer back");
});

it("The reader gets no preview while a saved departure is blocked or the goal is open for editing", async () => {
  await open();
  await press("Edit goal");
  panel.checked_at = 1234;
  act(() => push({ ...snapshot, panel }));
  await settle();
  expect(text()).not.toContain("Steer back");
  act(() => push({ ...snapshot, panel: { ...panel, reading_reason: "daily-cap" } }));
  await press("Cancel");
  expect(text()).not.toContain("Steer back");
  expect(posts("/api/correction")).toHaveLength(1);
});

it("The reader never registers from an old button after leaving the panel", async () => {
  await open();
  const click = button("Copy").onPress;
  visible = false;
  await display();
  await click();
  expect(posts()).toEqual([]);
  expect(clipboard).not.toHaveBeenCalled();
});

it("The reader can still check progress after a failed preview", async () => {
  rpc.set("correction", async () => { throw new Error("offline"); });
  await open();
  expect(text()).not.toContain(refusal);
  expect(button("Check progress again").disabled).toBe(false);
});

it("The reader cannot steer a live estimate or an unsaved goal", async () => {
  await open();
  const stored = panel.drift_view;
  const drift_view = { ...panel.drift_view, reading: false, pill: { level: "high", source: "live", so_far: true } };
  panel.drift_view = drift_view;
  panel.checked_at = null;
  act(() => push({ ...snapshot, panel }));
  await settle();
  expect(text()).not.toContain("Steer back");
  expect(text()).toContain("Live estimate");
  panel.drift_view = stored;
  const session = { ...panel.session, annotation_goal: null };
  const draft = { text: "Review the queue", source: "first-prompt", at: 100 };
  act(() => push({ ...snapshot, panel: { ...panel, session, draft } }));
  await settle();
  expect(text()).not.toContain("Steer back");
  expect(posts("/api/correction")).toHaveLength(1);
});

it("The reader sees the insertion note for only the last hundred checks on this device", async () => {
  // Keep this bounded test local after the initial board response.
  rpc.set("correction", async () => ({ state: "correction", parts: [starter] }));
  rpc.set("register", async () => ({ state: "registered" }));
  await open();
  const show = async (checked_at: number) => {
    act(() => push({ ...snapshot, panel: { ...panel, checked_at } }));
    await settle();
  };
  for (let n = 1; n <= 101; n++) {
    await show(n);
    await press("Put in composer");
  }
  await show(2);
  expect(text()).toContain(note);
  await show(1);
  expect(text()).toContain("Steer back");
  expect(text()).not.toContain(note);
});

it("The reader ignores a timeline reply that arrives after leaving the panel", async () => {
  let resolve!: (page: object) => void;
  refetch.mockResolvedValueOnce(tail()).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await open();
  await press("Put in composer");
  visible = false;
  await display();
  resolve({ ...tail(21), entries: [row("user_message", 21)] });
  await settle();
  visible = true;
  await display();
  expect(text()).toContain(note);
  expect(text()).not.toContain(sent);
});
