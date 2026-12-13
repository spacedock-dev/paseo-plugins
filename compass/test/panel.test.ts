import { readFileSync } from "node:fs";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import contribute from "../index.client";
import { CompassPanel } from "../client/data";
import type { Panel } from "../shared/compass";

const examples = JSON.parse(readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url), "utf8"));
const sample = (index = 1): Panel => structuredClone(examples[index].body);
const binding = "a".repeat(64);
const target = { workspaceId: "w", agentId: "agent-a" };
const invoke = vi.fn();
const setTitle = vi.fn();
const closed = vi.fn();
const subscriptions = vi.fn();
let push: (event: unknown) => void;
let focus: string, active: string, status: string, connection: string;
let visible: boolean;
let tabState: unknown;
let view: ReactTestRenderer;
const tabs = [
  { id: "a", title: "Alpha", params: { agentId: "agent-a" } },
  { id: "b", title: "Beta", params: { agentId: "agent-b" } },
  { id: "file", title: "Readme", params: {} },
];
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator", View: "View", Text: "Text", ScrollView: "ScrollView",
  Pressable: "Pressable", TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ProviderIcon: "ProviderIcon" }));
vi.mock("@getpaseo/plugin/client", () => ({
  useWorkspaceLayout: (_id: string, select: (state: object) => unknown) => select({
    focusedTabId: focus, tabs, explorer: { visible }, panes: [{ kind: "explorer", activeTabId: active }],
  }),
  useAgent: (id: string, select: (a: object) => unknown) => select({
    id, workspaceId: "w", title: id === "agent-a" ? "Alpha" : "Beta", status,
    provider: id === "agent-a" ? "claude" : "codex",
  }),
  useRpc: ({ name }: { name: string }) => (input: object) => invoke(name, input),
  useSubscription: ({ name }: { name: string }, input: object, receive: typeof push) => {
    push = receive;
    const key = JSON.stringify(input);
    useEffect(() => { subscriptions(name, JSON.parse(key)); return () => { closed(); }; }, [name, key]);
    return { status: connection };
  },
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.useFakeTimers();
  focus = "a";
  active = "panel";
  visible = true;
  tabState = undefined;
  status = "running";
  connection = "live";
});
afterEach(() => {
  if (view) act(() => view.unmount());
  vi.useRealTimers();
});

function render(compact = false) {
  const element = createElement(CompassPanel, {
    workspaceId: "w", theme: { colors: { surface0: "paper", foreground: "ink" } }, layout: { compact },
    tab: { id: "panel", setTitle, state: tabState, setState: (state: unknown) => { tabState = state; } },
  } as unknown as PluginWorkspacePanelProps);
  act(() => {
    if (view?.toJSON()) view.update(element);
    else view = create(element);
  });
}
function emit(panel = sample(), stopped?: string) {
  act(() => push({ state: "panel", port: 8102, binding, panel, stopped }));
}
function text() {
  function read(node: ReactTestRendererJSON | string): string {
    return typeof node === "string" ? node : (node.children ?? []).map(read).join(node.type === "Text" ? "" : " ");
  }
  return read(view.toJSON() as ReactTestRendererJSON).replace(/\s+/g, " ");
}
function button(accessibilityLabel: string) {
  return view.root.findByProps({ accessibilityLabel, accessibilityRole: "button" }).props;
}
async function press(label: string) {
  const control = button(label);
  expect(control.disabled).toBe(false);
  await act(async () => { control.onPress(); });
}
function ready() {
  const panel = sample();
  panel.reading_job = null;
  return panel;
}

it("The reader opens one themed Explorer panel and gets guidance before focusing an agent", () => {
  const remove = vi.fn();
  const addWorkspacePanel = vi.fn().mockReturnValue(remove);
  const cleanup = contribute({ addWorkspacePanel } as unknown as PluginClientContext);
  expect(addWorkspacePanel).toHaveBeenCalledOnce();
  expect(addWorkspacePanel.mock.calls[0][0]).toMatchObject({ title: "Compass", locations: ["explorer"], Component: CompassPanel });
  focus = "file";
  render();
  expect(text()).toContain("Open an agent");
  expect(view.root.find(n => String(n.type) === "Text" && n.props.children === text()).props.style.color).toBe("ink");
  expect(subscriptions).not.toHaveBeenCalled();
  expect(cleanup).toBe(remove);
});

it("The reader follows focus immediately, keeps the agent over a file and stops watching hidden tabs", () => {
  render();
  expect(subscriptions).toHaveBeenCalledWith("watch", target);
  emit(ready());
  expect(text()).toContain("Alpha Working");
  focus = "file";
  render();
  expect(text()).toContain("Alpha Working");
  expect(subscriptions).toHaveBeenCalledTimes(1);
  focus = "b";
  render();
  expect(text()).not.toContain("placeholder parser");
  expect(subscriptions).toHaveBeenLastCalledWith("watch", { ...target, agentId: "agent-b" });
  emit(sample(2));
  expect(text()).toContain("Beta Quiet");
  expect(setTitle).toHaveBeenLastCalledWith("Compass · Beta");
  active = "files";
  render();
  expect(closed).toHaveBeenCalledTimes(2);
  active = "panel";
  visible = false;
  render();
  expect(subscriptions).toHaveBeenCalledTimes(2);
  visible = true;
  render();
  expect(subscriptions).toHaveBeenCalledTimes(3);
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader gets a delayed passive read after a turn and a fresh watch after disconnect", () => {
  render();
  emit(ready());
  status = "idle";
  render();
  act(() => { vi.advanceTimersByTime(1999); });
  expect(subscriptions).toHaveBeenCalledTimes(1);
  act(() => { vi.advanceTimersByTime(1); });
  expect(subscriptions).toHaveBeenCalledTimes(2);
  connection = "error";
  render();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(subscriptions).toHaveBeenCalledTimes(3);
  expect(invoke).not.toHaveBeenCalled();
});

it.each([false, true])("The reader sees exact cited numbers and local times without a jump, compact %s", compact => {
  render(compact);
  const panel = ready();
  const drift = panel.drift_view;
  const at = new Date(2026, 1, 2, 10, 58).getTime() / 1000;
  drift.pill = { source: "analysis", level: "high", so_far: false };
  drift.analysis = { level: "high", reasons: [], withheld: false };
  drift.departures = ["goal"];
  drift.lines = [{ key: "goal", state: "departs", clause: "Keep the API", detail: "Renamed a method.",
    cites: ["message", "missing", "tool"], numbers: ["wrong"] }];
  panel.citations = [
    { fact_id: "tool", number: "43.2", at: at + 60, type: "tool_report", summary: "payments.ts" },
    { fact_id: "message", number: "41", at, type: "assistant_message", summary: "I renamed it." },
    { fact_id: "other", number: null, at, summary: "unrelated" },
  ];
  panel.entries_since = 3;
  emit(panel);
  expect(text()).toMatch(/Off course.*Keep the API.*I renamed it. #41 · 10:58.*payments.ts #43.2 · 10:59.*3 new entries since/);
  expect(text()).not.toMatch(/unrelated|wrong|Show in conversation/i);
  expect(view.root.findAllByProps({ accessibilityLabel: "Show in conversation" })).toHaveLength(0);
  panel.session.harness = "codex";
  emit(panel);
  expect(text()).toMatch(/Departs from your goal · 1.*#41 · 10:58/);
  expect(view.root.findAllByProps({ testID: "meter" })).toHaveLength(0);
  drift.departures = [];
  drift.lines = [];
  emit(panel);
  expect(text()).toContain("No departure found in what Compass read");
});

it("The reader sees only current levels and never mistakes a withheld or live estimate for a saved check", () => {
  render();
  const p = ready();
  p.session.state = "needs_input";
  p.entries_since = 1;
  emit(p);
  expect(text()).toMatch(/Waiting on you.*On track.*1 new entry since/);
  p.session.ended_at = 100;
  p.session.annotation_revision = 2;
  emit(p);
  expect(text()).toMatch(/Ended.*Out of date.*goal changed/);
  p.session.annotation_revision = 1;
  p.drift_view.stale = { kind: "withdrawn", before: null };
  emit(p);
  expect(text()).toContain("withdrew");
  p.drift_view.stale = null;
  p.drift_view.latest_check_withheld = true;
  emit(p);
  expect(text()).toContain("withheld");
  expect(text()).not.toContain("On track");
  p.drift_view.latest_check_withheld = false;
  p.drift_view.reading = false;
  p.drift_view.analysis = null;
  p.drift_view.pill!.source = "monitor";
  p.drift_view.live_on = true;
  emit(p);
  expect(text()).toMatch(/Live monitor is on.*Live estimate.*On track/);
  expect(text()).not.toContain("Checked ");
});

it("The reader sees published card and line steps without a board-only control or an automatic press", async () => {
  render();
  emit(sample(11));
  expect(text()).toMatch(/Out of date.*work has changed.*Check progress again for a reading.*Run a check that shows/);
  emit(sample(12));
  expect(text()).toMatch(/Can't tell.*Settle the direction on the Compass board.*Check progress again\./);
  expect(text()).not.toMatch(/uncited|later-direction/);
  expect(view.root.findAllByProps({ accessibilityLabel: "Check progress again" })).toHaveLength(0);
  emit(sample(14));
  expect(text()).toContain("Resume AI use on the Compass board.");
  expect(text()).not.toMatch(/Uses AI|Edit goal/);
  emit(sample(13));
  expect(text()).toMatch(/Goal too vague to check.*Edit the goal to say/);
  expect(view.root.findAllByProps({ accessibilityLabel: "Edit goal" })).toHaveLength(1);
  await press("Edit goal");
  expect(view.root.findByProps({ multiline: true }).props.value).toBe("Ship the placeholder parser");
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader sees the selected route, disclosed words, ids, bounded counts and no invented selection", async () => {
  render();
  const p = ready();
  p.reading_route = { ...sample(2).reading_route!, harness: "claude" };
  p.prompt_size = { prompt_bytes: 38912, maximum_prompt_bytes: 524288 };
  p.checks_left = 0;
  emit(p);
  await press("Show technical details");
  await press("What is sent");
  expect(text()).toContain("Port 8102");
  expect(text()).toContain("gpt-5.6-luna");
  expect(text()).toContain("Codex");
  expect(text()).toContain("38 KB of 512 KB");
  expect(text()).toContain(p.session.resume_id);
  expect(text()).toContain("agent-a");
  expect(text()).toContain("0 left");
  expect(text()).toContain(p.reading_route.disclosure);
  expect(text()).not.toMatch(/Entries read #1|undefined|null/);
  p.reading_reason = "store-unavailable";
  emit(p);
  expect(text()).not.toMatch(/Daily checks|Uses AI/);
  p.reading_reason = "daily-cap";
  emit(p);
  expect(text()).toMatch(/daily limit.*Last saved check.*On track/);
  expect(text()).not.toContain("Uses AI");
});

it("The reader adopts the exact draft once, sees the notice and cancels only the displayed job", async () => {
  focus = "b";
  render();
  const p = sample(2);
  emit(p);
  expect(text()).toMatch(/Review the queue.*Checking saves this draft.*Check progress.*Uses AI/);
  const job = sample().reading_job!;
  invoke.mockResolvedValueOnce({ state: "running", job, notice: job.notice });
  const check = button("Check progress");
  await act(async () => { check.onPress(); check.onPress(); });
  const who = { workspaceId: "w", agentId: "agent-b", binding };
  expect(invoke.mock.calls).toEqual([["press", { ...who, revision: 0, adopt: true }]]);
  expect(text()).toContain("Preparing what is sent");
  expect(text()).toContain(p.reading_route!.disclosure);
  invoke.mockResolvedValueOnce({ state: "cancelling" });
  await press("Cancel");
  expect(invoke).toHaveBeenLastCalledWith("cancel", { ...who, job: job.id });
  expect(text()).toContain("Cancelling");
  emit(sample(11), "cancelled");
  expect(text()).toContain("Check cancelled");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("The reader sees a watched phase, can follow an existing job and must refresh a cancellation race", async () => {
  render();
  emit();
  expect(text()).toContain(sample().reading_route!.disclosure);
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "in-flight", job: sample().reading_job });
  await press("Check progress again");
  expect(invoke).toHaveBeenCalledWith("press", { ...target, binding, revision: 1 });
  expect(text()).toContain("already running");
  invoke.mockResolvedValueOnce({ state: "not-running" });
  await press("Cancel");
  expect(text()).toContain("already stopped");
  expect(text()).not.toContain("Cancel");
  await press("Refresh");
  emit(ready());
  expect(text()).toContain("On track");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("The reader keeps edited words across a concurrent save and reloads before saving the new revision", async () => {
  render();
  const p = ready();
  emit(p);
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText("My edit"));
  p.session.annotation_revision = 2;
  p.session.annotation_goal = "Their change";
  emit(p);
  expect(text()).toContain("Someone saved a different goal.");
  expect(text()).toContain("Their change");
  expect(view.root.findByProps({ multiline: true }).props.value).toBe("My edit");
  await press("Reload goal");
  emit(p);
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText("Second edit"));
  invoke.mockResolvedValueOnce({ state: "revision-changed", revision: 3 });
  await press("Save goal");
  expect(invoke).toHaveBeenCalledWith("save", { ...target, binding, revision: 2, goal: "Second edit" });
  expect(text()).toContain("Your edit is still here.");
  expect(view.root.findAllByProps({ accessibilityLabel: "Save goal" })).toHaveLength(0);
  p.session.annotation_revision = 3;
  emit(p);
  expect(text()).toContain("Your edit is still here.");
  await press("Reload goal");
  emit(p);
  await press("Edit goal");
  invoke.mockResolvedValueOnce({ state: "saved", revision: 4 });
  await press("Save goal");
  p.session.annotation_revision = 4;
  emit(p);
  expect(view.root.findAllByProps({ multiline: true })).toHaveLength(0);
});

it("The reader can distinguish missing data, an unreadable goal and a refused or interrupted press", async () => {
  render();
  for (const [state, words] of [["starting", "starting"], ["home-missing", "Compass home"],
    ["no-board", "No Compass board"], ["unsupported-provider", "can't check"], ["not-found", "has not found"],
    ["update-plugin", "newer plugin"], ["update-compass", "too old"]]) {
    act(() => push({ state }));
    expect(text()).toContain(words);
  }
  const p = ready();
  p.session.annotation_goal_unreadable = true;
  emit(p);
  expect(text()).toContain("Saved goal unavailable");
  expect(text()).not.toContain("Uses AI");
  emit(sample(2));
  invoke.mockResolvedValueOnce({ state: "adoption-refused" });
  await press("Check progress");
  expect(text()).toContain("draft changed");
  await press("Reload goal");
  emit(ready());
  invoke.mockRejectedValueOnce(new Error("private"));
  await press("Check progress again");
  expect(text()).toContain("Refresh");
  expect(text()).not.toContain("private");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("The reader returns to the last agent after the phone overlay remounts over a file", () => {
  render(true);
  emit(ready());
  act(() => view.unmount());
  focus = "file";
  render(true);
  expect(subscriptions).toHaveBeenCalledTimes(2);
  expect(subscriptions).toHaveBeenLastCalledWith("watch", target);
});

it("The reader cannot inherit a late press or an editor from another focused agent", async () => {
  render();
  emit(ready());
  let complete!: (reply: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  await press("Check progress again");
  focus = "b";
  render();
  emit(sample(2));
  await act(async () => { complete({ state: "running", job: sample().reading_job }); });
  expect(text()).not.toContain("Cancel");
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText("Private words"));
  focus = "a";
  render();
  emit(ready());
  expect(view.root.findAllByProps({ multiline: true })).toHaveLength(0);
  expect(text()).not.toContain("Private words");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("The reader sees the board's step for an empty goal, a clipped draft and unavailable history", async () => {
  render();
  const p = sample(2);
  p.draft = null;
  p.next_step = { sentence: "Write down your goal.", control: "goal-editor" };
  emit(p);
  expect(text()).toContain("No goal yet");
  expect(text()).toContain("Write down your goal.");
  expect(view.root.findAllByProps({ accessibilityLabel: "Edit goal" })).toHaveLength(1);
  p.draft = { ...sample(2).draft!, source: "session-goal", cut: true };
  p.goal_history = null;
  emit(p);
  expect(text()).toContain("part of the session goal");
  expect(text()).toContain("Goal history unavailable");
  p.drift_view.state = "unavailable";
  emit(p);
  expect(text()).not.toMatch(/Edit goal|Check progress/);
  const history = ready();
  history.goal_history = [{ goal: "First goal", source: "first-prompt", at: 10, source_at: 9 }];
  emit(history);
  await press("Goal history · 1");
  expect(text()).toMatch(/First goal.*Saved from your first message/);
});

it("The reader sees why a check failed and never gets a spend button for an unavailable route", async () => {
  render();
  const p = ready();
  p.reading_route!.disclosure = "";
  emit(p);
  expect(text()).not.toMatch(/Uses AI|What is sent/);
  p.reading_route = null;
  emit(p);
  expect(text()).toContain("No check model");
  expect(text()).not.toMatch(/Uses AI|What is sent/);
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "failed", reason: "settling" });
  await press("Check progress again");
  expect(text()).toContain("Wait for the session");
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "in-flight" });
  await press("Check progress again");
  expect(text()).toContain("busy");
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "revision-changed" });
  await press("Check progress again");
  expect(text()).toContain("goal changed before the check");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("The reader sees the published advice once, including a board-only step during a pause", () => {
  render();
  const p = sample(14);
  p.next_step = { sentence: "Resume AI use on the Compass board. Then return here.", control: "resume-ai" };
  emit(p);
  expect(text().split("Resume AI use")).toHaveLength(2);
  expect(text()).toContain("Then return here.");
  const q = sample(12);
  for (const control of ["direction", "prompt-size", "add-line", null]) {
    q.next_step = { sentence: "Check this on the Compass board.", control };
    emit(q);
    expect(text()).toContain("Check this on the Compass board.");
    expect(view.root.findAllByProps({ accessibilityRole: "button" }).map(b => b.props.accessibilityLabel))
      .toEqual(["Show technical details", "What is sent"]);
  }
});

it("The reader sees unavailable quote fields without made-up numbers and a count even when the check time is unknown", () => {
  render();
  const p = ready();
  p.checked_at = null;
  p.entries_since = 5;
  p.drift_view.departures = ["goal"];
  p.drift_view.lines![0].state = "departs";
  p.drift_view.pill!.level = "medium";
  p.citations[0].number = null;
  p.citations[0].at = null;
  emit(p);
  expect(text()).toMatch(/Slightly off course.*Entry number unavailable · Time unavailable.*Check time unavailable · 5 new entries since/);
  expect(text()).not.toMatch(/#null|#undefined/);
});

it("The reader sees the selected entry count only when Compass publishes the diagnostic", async () => {
  render();
  emit(ready());
  await press("Show technical details");
  expect(text()).toContain("Entries read Selection unavailable");
  emit({ ...ready(), ...{ selection: { selected_entries: 0 } } });
  expect(text()).toContain("Entries read 0");
  expect(text()).toContain("Numbered entries 2");
});

it("The reader keeps the current job when the previous watch delivers a late read", async () => {
  render();
  emit(ready());
  const late = push;
  invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
  await press("Check progress again");
  act(() => late({ state: "panel", port: 8102, binding, panel: ready() }));
  expect(text()).toContain("Preparing what is sent");
  expect(text()).not.toContain("Check progress again");
});

it("The reader keeps a refused edit and cannot save it to a replacement board", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText("My refused change"));
  invoke.mockResolvedValueOnce({ state: "save-refused" });
  await press("Save goal");
  expect(text()).toContain("couldn't save");
  expect(view.root.findByProps({ multiline: true }).props.value).toBe("My refused change");
  act(() => push({ state: "panel", port: 8103, binding: "b".repeat(64), panel: ready() }));
  expect(text()).toContain("session or board changed");
  expect(view.root.findAllByProps({ accessibilityLabel: "Save goal" })).toHaveLength(0);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("The reader sees a binding warning with no goal and a cancelling job cannot be cancelled twice", async () => {
  render();
  const p = ready();
  p.session.annotation_goal = "";
  emit(p);
  expect(text()).toContain("Another session with the same short ID");
  p.reading_job = { ...sample().reading_job!, cancelling: true };
  emit(p);
  expect(text()).toContain("Cancelling");
  expect(button("Cancel").disabled).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader never gets a second check or a local edit action for the same published step", () => {
  render();
  const p = ready();
  p.drift_view.stale = { kind: "intent", before: 100 };
  p.next_step = { sentence: "Compare the current goal on the board.", control: "check-progress" };
  emit(p);
  expect(view.root.findAllByProps({ accessibilityLabel: "Check progress again" })).toHaveLength(1);
  expect(text()).toContain("Compare the current goal on the board.");
  expect(invoke).not.toHaveBeenCalled();
  p.drift_view.stale = null;
  p.reading_route = { ...p.reading_route!, provider: "other" };
  emit(p);
  expect(text()).not.toContain("Uses AI");
});
