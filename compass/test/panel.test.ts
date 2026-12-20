import { readFileSync } from "node:fs";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.client";
import { Panel as RenderedPanel } from "../client/Panel";
import { CompassPanel } from "../client/data";
import { LivePanel } from "../client/SteerBack";
import { states } from "../design/states";
import { type Panel, panel as panelSchema, retryBlocked } from "../shared/compass";

const examples = JSON.parse(readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url), "utf8"));
const sample = (index = 1): Panel => structuredClone(examples[index].body);
const binding = "a".repeat(64);
const target = { workspaceId: "w", agentId: "agent-a" };
const invoke = vi.fn();
const openExternalUrl = vi.fn();
const setTitle = vi.fn();
const closed = vi.fn();
const subscriptions = vi.fn();
let push: (event: unknown) => void;
let focus: string, active: string, status: string, connection: string;
let visible: boolean, pane: string;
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
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ProviderIcon: "ProviderIcon", useToast: () => ({}) }));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: (url: string) => openExternalUrl(url),
  usePaseo: () => ({}), useComposers: () => [],
  useWorkspaceLayout: (_id: string, select: (state: object) => unknown) => select({
    focusedTabId: focus, tabs, explorer: { visible }, panes: [{ kind: pane, activeTabId: active }],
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
  pane = "explorer";
  tabState = undefined;
  status = "running";
  connection = "live";
});
afterEach(() => {
  if (view) act(() => view.unmount());
  vi.useRealTimers();
});

function render(compact = false, workspaceId = "w") {
  const element = createElement(CompassPanel, {
    workspaceId, theme: { colors: { surface0: "paper", foreground: "ink" } }, layout: { compact },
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
function settledSample(index: number) {
  const p = sample(index);
  Object.assign(p.drift_view, { unsettled: false, unsettled_count: 0 });
  return p;
}
function ready() {
  const panel = sample();
  panel.reading_job = null;
  return panel;
}

it("The reader opens one themed Explorer panel and gets guidance before focusing an agent", () => {
  const remove = vi.fn();
  const addWorkspacePanel = vi.fn().mockReturnValue(remove);
  const removeBadge = vi.fn();
  const addWorkspaceRowBadgeItem = vi.fn().mockReturnValue(removeBadge);
  const cleanup = contribute({ addWorkspacePanel, addWorkspaceRowBadgeItem } as unknown as PluginClientContext);
  expect(addWorkspacePanel).toHaveBeenCalledOnce();
  expect(addWorkspacePanel.mock.calls[0][0]).toMatchObject({ title: "Compass", locations: ["explorer"], Component: CompassPanel });
  focus = "file";
  render();
  expect(text()).toContain("Open an agent");
  expect(view.root.find(n => String(n.type) === "Text" && n.props.children === text()).props.style.color).toBe("ink");
  expect(subscriptions).not.toHaveBeenCalled();
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
  expect(removeBadge).toHaveBeenCalledOnce();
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

it("The reader sees the board's duration and file count without line totals", () => {
  render();
  emit();
  expect(text()).toContain("At a glance Running for 59 min Files changed 0 Show technical details");
  focus = "b";
  render(true);
  emit(sample(2));
  expect(text()).toContain("Running for Unavailable Files changed Unavailable");
  emit(sample(11));
  expect(text()).toContain("Running for Unavailable Files changed 1 Show technical details");
});

it("The reader sees Unavailable for each field omitted by an older board", () => {
  render();
  const panel = ready();
  delete panel.files_changed;
  emit(panel);
  expect(text()).toContain("Running for 59 min Files changed Unavailable");
  delete panel.running_for_seconds;
  emit(panel);
  expect(text()).toContain("Running for Unavailable Files changed Unavailable");
  emit({ ...panel, files_changed: 4 });
  expect(text()).toContain("Running for Unavailable Files changed 4");
});

it("The reader sees Unavailable, not zero, when a decoded older board omits both fields", () => {
  const older: Record<string, unknown> = { ...ready() };
  delete older.running_for_seconds;
  delete older.files_changed;
  const decoded = panelSchema.parse(older);
  expect(decoded.running_for_seconds).toBeUndefined();
  expect(decoded.files_changed).toBeUndefined();
  render();
  emit(decoded);
  expect(text()).toContain("Running for Unavailable Files changed Unavailable");
});

it.each([
  [0, "under 1 min"], [59, "under 1 min"], [60, "1 min"], [779, "12 min"],
  [3599, "59 min"], [3600, "1 h"], [3659, "1 h"], [3900, "1 h 5 min"],
  [7199, "1 h 59 min"], [7501, "2 h 5 min"],
])("The reader sees %i seconds as %s when the file count is withheld", (seconds, duration) => {
  render();
  emit({ ...ready(), running_for_seconds: seconds, files_changed: null });
  expect(text()).toContain(`Running for ${duration} Files changed Unavailable`);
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
    cites: ["message", "missing", "empty", "tool"], numbers: ["wrong"] }];
  panel.citations = [
    { fact_id: "tool", number: "43.2", at: at + 60, type: "tool_report", summary: "payments.ts" },
    { fact_id: "message", number: "41", at, type: "assistant_message", summary: "I renamed it." },
    { fact_id: "other", number: null, at, summary: "unrelated" },
    { fact_id: "empty", number: "97", at, summary: "" },
  ];
  panel.entries_since = 3;
  emit(panel);
  expect(text()).toMatch(/Off course.*Keep the API.*I renamed it. #41 · 10:58.*payments.ts #43.2 · 10:59.*3 new entries since/);
  expect(text()).toContain("Agent said I renamed it.");
  expect(text()).not.toMatch(/unrelated|wrong|#97|Show in conversation/i);
  drift.pill = null;
  drift.analysis = null;
  drift.lines.push({ key: "ignored", state: "departs", detail: "Unpublished", clause: "Unpublished", cites: ["other"] });
  emit(panel);
  expect(text()).toMatch(/Departs from your goal · 1.*I renamed it. #41/);
  expect(text()).not.toMatch(/Can't tell|Unpublished|unrelated/);
  drift.pill = { source: "analysis", level: "high", so_far: false };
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
  expect(text()).toMatch(/Ended.*Out of date.*earlier goal/);
  p.revision_read = 2;
  p.drift_view.stale = { kind: "withdrawn", before: null };
  emit(p);
  expect(text()).toContain("This check was withdrawn.");
  p.drift_view.stale = null;
  p.drift_view.latest_check_withheld = true;
  emit(p);
  // DriftLevelView.tsx absence()
  expect(text()).toContain("The latest progress check did not produce a reading.");
  expect(text()).not.toContain("On track");
  p.drift_view.latest_check_withheld = false;
  p.drift_view.reading = false;
  p.drift_view.analysis = null;
  p.drift_view.pill!.source = "monitor";
  p.drift_view.live_on = true;
  emit(p);
  expect(text()).toMatch(/Live monitor So far: On track/);
  expect(text()).not.toContain("Checked ");
});

it.each([true, false])("The reader sees the time of an out-of-date check or learns that the time is unavailable (paused %s)", paused => {
  render();
  const p = settledSample(11);
  p.checked_at = new Date(2026, 2, 10, 14, 37).getTime() / 1000;
  if (paused) {
    p.reading_reason = "model-calls-paused";
    p.next_step = { control: "resume-ai", sentence: "Resume on this board." };
  }
  emit(p);
  expect(text()).toMatch(/Last saved check Out of date.*earlier work.*Checked at 14:37/);
  if (paused) {
    expect(text()).toContain("Checked at 14:37 AI use is paused. Next step Resume on this board.");
    expect(text().match(/Next step/g)).toHaveLength(1);
    expect(text()).not.toMatch(/Uses AI|Check progress/);
  } else {
    expect(button("Check progress again").disabled).toBe(false);
  }
  p.checked_at = null;
  emit(p);
  expect(text()).toMatch(/Last saved check Out of date.*Check time unavailable/);
});

it("The reader sees published card and line steps without a board-only control or an automatic press", async () => {
  render();
  const stale = settledSample(11);
  emit(stale);
  expect(text()).toMatch(/Out of date.*earlier work.*Check progress again for a reading.*Check progress again, or edit your goal/);
  const mixed = sample(12);
  expect(mixed.drift_view.analysis!.withheld).toBe(false);
  emit(mixed);
  // DriftLevelView.tsx withheldReason() via sentences.ts BLOCKER_LINES
  expect(text()).toMatch(/Can't tell A later direction of yours is unsettled\. Next step Settle your message first. You sent a later message\. If it changes your goal, edit the goal to include it\..*Edit goal/);
  expect(text()).not.toContain("Settle the direction");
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

it("The reader sees the CLI provider in technical details only when the board names one", async () => {
  render();
  const p = ready();
  emit(p);
  await press("Show technical details");
  expect(text()).toContain("CLI provider Claude Code");
  expect(text()).not.toContain("Sign-in");
  delete p.reading_route!.label;
  emit(p);
  expect(text()).toContain("CLI provider claude");
  p.reading_route = null;
  emit(p);
  expect(text()).not.toContain("CLI provider");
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
  expect(text()).toContain("CLI provider Codex");
  expect(text()).toContain("Goal revision checked 1");
  expect(text()).toContain("activity to OpenAI.");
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
  const notice = { ...job.notice, provider: "codex", destination: "api.openai.com" };
  invoke.mockResolvedValueOnce({ state: "running", job: { ...job, provider: "codex", notice: undefined }, notice });
  const check = button("Check progress");
  await act(async () => { check.onPress(); check.onPress(); });
  const who = { workspaceId: "w", agentId: "agent-b", binding };
  expect(invoke.mock.calls).toEqual([["press", { ...who, evidence: expect.any(String), revision: 0, adopt: true }]]);
  expect(text()).toContain("Preparing what is sent");
  expect(text()).toContain(p.reading_route!.disclosure);
  invoke.mockResolvedValueOnce({ state: "cancelling" });
  await press("Cancel");
  expect(invoke).toHaveBeenLastCalledWith("cancel", { ...who, job: job.id });
  expect(subscriptions).toHaveBeenCalledTimes(3);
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
  expect(invoke).toHaveBeenCalledWith("press", { ...target, binding, evidence: expect.any(String), revision: 1 });
  expect(text()).toContain("already running");
  invoke.mockResolvedValueOnce({ state: "not-running" });
  await press("Cancel");
  emit(ready());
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
  expect(text()).toMatch(/Current goal.*Their change.*Your edit/);
  expect(input().value).toBe("My edit");
  typeGoal("Second edit");
  invoke.mockResolvedValueOnce({ state: "revision-changed", revision: 3 });
  await press("Save goal");
  expect(invoke).toHaveBeenCalledWith("save", { ...target, binding, revision: 2, goal: "Second edit", expected_resume_id: p.session.resume_id });
  expect(text()).toContain("Your edit is still here.");
  expect(view.root.findAllByProps({ accessibilityLabel: "Save goal" })).toHaveLength(0);
  p.session.annotation_revision = 3;
  emit(p);
  expect(text()).toContain("Your edit is still here.");
  await press("Reload goal");
  emit(p);
  expect(input().value).toBe("Second edit");
  invoke.mockResolvedValueOnce({ state: "saved", revision: 4 });
  await press("Save goal");
  expect(invoke).toHaveBeenLastCalledWith("save", { ...target, binding, revision: 3, goal: "Second edit", expected_resume_id: p.session.resume_id });
  expect(text()).toContain("Reading Compass");
  expect(subscriptions).toHaveBeenCalledTimes(5);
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
  emit(sample(2));
  expect(text()).toContain("draft changed");
  expect(text()).not.toMatch(/Review the queue|Is it on track/);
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

it("The reader sees which message a clipped draft came from", async () => {
  render();
  const p = sample(2);
  for (const [name, words] of [
    ["first-prompt", "Drafted from part of your first message"],
    ["latest-prompt", "Drafted from part of your latest message"],
    ["session-goal", "Drafted from part of the session goal"],
    ["sent-prompt", "Drafted from part of the session"],
  ] as const) {
    p.draft = { ...sample(2).draft!, source: name, cut: true };
    emit(p);
    expect(text()).toContain(words);
    expect(text()).not.toMatch(name === "session-goal" ? /part of your/ : /part of the session goal/);
  }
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
  expect(view.root.findAllByProps({ accessibilityLabel: "Edit goal" })).toHaveLength(1);
  expect(text()).toContain("Goal history unavailable");
  p.drift_view.state = "unavailable";
  emit(p);
  expect(text()).not.toMatch(/Edit goal|Check progress/);
  const history = ready();
  history.goal_history = [{ goal: "First goal", source: "first-prompt", at: 10, source_at: 9 }];
  history.goal_history.unshift({ goal: "Second goal", source: "latest-prompt", at: 20, source_at: 19 });
  history.session.annotation_goal_source = "typed";
  history.draft = sample(2).draft;
  emit(history);
  await press("Goal history · 2");
  expect(text()).toMatch(/Edited by you.*Second goal.*Saved from your latest message.*First goal.*Saved from your first message/);
  expect(text()).not.toContain("Review the queue");
});

it("The reader cannot start a check or open What is sent when the disclosure is only whitespace", () => {
  render();
  const p = ready();
  p.reading_route!.disclosure = " \t\n ";
  emit(p);
  expect(text()).toContain("No check model is available.");
  expect(text()).not.toMatch(/Check progress|What is sent/);
});

it("The reader sees the running check's destination when the disclosure is only whitespace", () => {
  render();
  const p = sample();
  p.reading_route!.disclosure = "   ";
  emit(p);
  expect(text()).toContain("This check sends data to api.anthropic.com.");
  expect(text()).not.toContain("What is sent");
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
  invoke.mockResolvedValueOnce({ state: "in-flight" });
  await press("Check progress again");
  expect(text()).toContain("busy");
  await press("Refresh");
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
  delete q.keep_goal;
  for (const control of ["direction", "prompt-size", "add-line", null]) {
    q.next_step = { sentence: "Check this on the Compass board.", control };
    emit(q);
    expect(text()).toContain("Check this on the Compass board.");
    expect(view.root.findAllByProps({ accessibilityRole: "button" }).map(b => b.props.accessibilityLabel))
      .toEqual(["Edit goal", "Show technical details", "What is sent"]);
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

it.each(["saved", "empty"])("The reader sees the Claude Code binding note only in technical details when the goal is %s", async kind => {
  render();
  const p = ready();
  if (kind === "empty") p.session.annotation_goal = "";
  const note = states.binding.session.goal.bindingWhy!;
  p.session.annotation_binding_why = note;
  emit(p);
  expect(text()).not.toMatch(/same short ID|Check that the goal belongs to this session/);
  expect(text()).not.toContain(note);
  await press("Show technical details");
  expect(text()).toContain(`Goal ${note}`);
});

it("The reader sees a Claude Code draft's binding note only in technical details", async () => {
  render();
  const p = sample(2);
  const note = states.binding.session.goal.bindingWhy!;
  p.session = { ...p.session, harness: "claude", sid: sample().session.sid, annotation_binding_why: note };
  emit(p);
  expect(text()).toContain("Checking saves this draft");
  expect(text()).not.toMatch(/same short ID|Check that the goal belongs to this session/);
  expect(text()).not.toContain(note);
  await press("Show technical details");
  expect(text()).toContain(note);
});

it("The reader sees only the current session's binding note in technical details after a refused draft check", async () => {
  render();
  const p = sample(2);
  const note = states.binding.session.goal.bindingWhy!;
  p.session = { ...p.session, harness: "claude", sid: sample().session.sid, annotation_binding_why: note };
  emit(p);
  invoke.mockResolvedValueOnce({ state: "adoption-refused" });
  await press("Check progress");
  expect(text()).toContain("draft changed");
  expect(text()).not.toContain(note);
  await press("Show technical details");
  expect(text()).toContain(`Goal ${note}`);
  emit(structuredClone(p));
  expect(text()).toContain(`Goal ${note}`);
  emit({ ...p, session: { ...p.session, annotation_binding_why: "" } });
  expect(text()).toContain("draft changed");
  expect(text()).not.toContain(note);
  emit(p);
  expect(text()).toContain(`Goal ${note}`);
  emit(sample(2));
  await press("Show technical details");
  expect(text()).toContain("Port 8102");
  expect(text()).not.toMatch(/draft changed/);
  expect(text()).not.toContain(note);
});

it("The reader cannot cancel a cancelling job twice when there is no goal", () => {
  render();
  const p = ready();
  p.session.annotation_goal = "";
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

function deferReply() {
  let finish!: (result: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  return finish;
}
const input = () => view.root.findByProps({ multiline: true }).props;
const typeGoal = (words: string) => act(() => { input().onChangeText(words); });

it.each(["binding", "port", "sid", "resume", "revision"])("The reader never inherits a pending check after a change of %s", async key => {
  render();
  emit(ready());
  const finish = deferReply();
  await press("Check progress again");
  expect(button("Check progress again").disabled).toBe(true);
  const panel = ready();
  if (key === "sid") panel.session.sid = "abc12345";
  if (key === "resume") panel.session.resume_id = "different";
  if (key === "revision") panel.session.annotation_revision = 2;
  act(() => push({ state: "panel", port: key === "port" ? 8103 : 8102, binding: key === "binding" ? "b".repeat(64) : binding, panel }));
  expect(button("Check progress again").disabled).toBe(false);
  await act(async () => finish({ state: "running", job: sample().reading_job }));
  expect(text()).not.toMatch(/Cancel|Preparing/);
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader keeps a new job and cancels only that job when an earlier Cancel returns", async () => {
  render();
  emit(ready());
  const finish = deferReply();
  const late = push;
  await press("Check progress again");
  await act(async () => {
    finish({ state: "running", job: sample().reading_job });
    await Promise.resolve();
    await Promise.resolve();
    late({ state: "panel", port: 8102, binding, panel: ready() });
  });
  expect(text()).toContain("Cancel");
  const cancel = deferReply();
  await press("Cancel");
  expect(button("Cancel").disabled).toBe(true);
  const next = sample();
  next.reading_job!.id = "second-job";
  next.reading_job!.phase = "waiting";
  emit(next);
  await act(async () => cancel({ state: "cancelling" }));
  expect(text()).toContain("Waiting for Claude");
  expect(button("Cancel").disabled).toBe(false);
  invoke.mockResolvedValueOnce({ state: "cancel-refused" });
  await press("Cancel");
  expect(invoke).toHaveBeenLastCalledWith("cancel", { ...target, binding, job: "second-job" });
  emit(next);
  expect(text()).toContain("couldn't cancel");
});

it("The reader sees the running job's notice even when the next check changes provider or destination", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
  await press("Check progress again");
  expect(text()).toContain("To: Anthropic");
  const p = sample();
  p.reading_route = sample(2).reading_route;
  emit(p);
  expect(text()).toContain("To: Anthropic");
  expect(text()).not.toContain("To: OpenAI");
  act(() => push({ state: "panel", port: 8102, binding: "b".repeat(64), panel: p }));
  expect(text()).toContain("api.anthropic.com");
  expect(text()).not.toContain("To: OpenAI");
  p.reading_route = { ...ready().reading_route!, destination: "elsewhere", words_destination: "elsewhere" };
  p.reading_job!.id = "another";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
});

it.each(["saved", "revision-changed"])("The reader can keep typing after a conflict without losing words to a late %s", async state => {
  render();
  emit(ready());
  await press("Edit goal");
  typeGoal("First edit");
  const finish = deferReply();
  await press("Save goal");
  expect(button("Save goal").disabled).toBe(true);
  expect(input().editable).toBe(false);
  expect(button("Cancel").disabled).toBe(true);
  const p = ready();
  p.session.annotation_revision = 2;
  p.session.annotation_goal = "Their edit";
  emit(p);
  expect(input().editable).toBe(true);
  typeGoal("My revised edit");
  await act(async () => finish({ state, revision: 2 }));
  emit(ready());
  expect(text()).toContain("Their edit");
  expect(input().value).toBe("My revised edit");
  expect(text()).not.toContain("Save goal");
  p.session.sid = "new-id";
  emit(p);
  expect(view.root.findAllByProps({ multiline: true })).toHaveLength(0);
  expect(text()).not.toContain("My revised edit");
});

it("The reader can discard a failed edit and must reload after the board reports a change", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  typeGoal("Mine");
  invoke.mockRejectedValueOnce(new Error("private"));
  await press("Save goal");
  expect(text()).toContain("couldn't confirm the save");
  expect(input().value).toBe("Mine");
  await press("Cancel");
  expect(view.root.findAllByProps({ multiline: true })).toHaveLength(0);
  await press("Edit goal");
  invoke.mockResolvedValueOnce({ state: "changed" });
  await press("Save goal");
  expect(text()).toContain("Reload goal");
  expect(subscriptions).toHaveBeenCalledTimes(2);
});

it("The reader sees why a retry stopped and knows that checking again saves the draft", async () => {
  render(true);
  const p = sample(2);
  emit(p);
  for (const reply of [{ state: "failed", reason: "turn-stop" }, { state: "cancelled" }, { state: "daily-cap" }]) {
    invoke.mockResolvedValueOnce(reply);
    await press(reply.state === "failed" ? "Check progress" : "Check progress again");
    emit(p);
    expect(text()).toContain(reply.state === "failed" ? "while the session is working" :
      reply.state === "cancelled" ? "Check cancelled" : "daily limit");
    if (reply.state !== "daily-cap") expect(text()).toMatch(/Checking saves this draft.*Check progress again/);
  }
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke.mock.calls.every(([, args]) => args.adopt)).toBe(true);
});

it.each(["Can't tell", "Too early to tell", "Goal too vague to check"])(
  "The reader can edit the saved goal in one place after %s and keeps the draft while a check runs", async answer => {
    render();
    const p = sample(answer === "Goal too vague to check" ? 13 : 12);
    if (answer === "Too early to tell") {
      delete p.keep_goal;
      p.drift_view.analysis!.reasons = ["outcome-not-reached"];
      p.next_step = { control: "check-progress", sentence: "Check after another turn." };
    }
    emit(p);
    expect(text()).toContain(answer);
    expect(view.root.findAllByProps({ accessibilityRole: "button", accessibilityLabel: "Edit goal" })).toHaveLength(1);
    // A later message puts Edit goal on the next step; otherwise it sits beside the goal.
    if (answer === "Can't tell") expect(text()).toMatch(/Next step Settle your message first. You sent a later message.*Edit goal/);
    if (answer === "Too early to tell") expect(text()).toContain("Goal Edit goal");
    await press("Edit goal");
    expect(input().value).toBe(p.session.annotation_goal);
    typeGoal("Keep the payment API");
    const save = button("Save goal");
    const change = input().onChangeText;
    expect(save.disabled).toBe(false);
    emit({ ...p, reading_job: sample().reading_job });
    expect(button("Save goal").disabled).toBe(true);
    expect(input().editable).toBe(false);
    expect(input().value).toBe("Keep the payment API");
    expect(text()).toContain("A check is running");
    await act(async () => { change("Late edit"); save.onPress(); });
    expect(invoke).not.toHaveBeenCalled();
    emit(p);
    expect(input().value).toBe("Keep the payment API");
    expect(input().editable).toBe(true);
    expect(button("Save goal").disabled).toBe(false);
  });

it("The reader sees uncertainty and the next step before the time for either harness", () => {
  render();
  for (const harness of ["claude", "codex"] as const) {
    const p = sample(12);
    p.session.harness = harness;
    p.drift_view.analysis = null;
    emit(p);
    expect(text()).toMatch(/Can't tell.*Next step.*Checked at/);
    p.drift_view.lines![0].result = "goal too vague to analyze against";
    p.next_step = sample(13).next_step;
    emit(p);
    expect(text()).toMatch(/Goal too vague to check Give the goal a specific outcome Compass can check.*Next step.*Edit goal.*Checked at/);
    expect(text()).not.toMatch(/No departure|Uses AI/);
  }
});

it("The reader sees a live estimate as distinct from a saved reading, including when it is too early", async () => {
  render();
  const p = ready();
  p.drift_view.reading = false;
  p.drift_view.analysis = null;
  emit(p);
  expect(text()).not.toContain("On track");
  p.drift_view.pill = null;
  p.drift_view.estimate = { level: "not_enough", source: "monitor" };
  p.next_step = { sentence: "Give it time.", control: "check-progress" };
  emit(p);
  expect(text()).toMatch(/Live monitor.*Too early to tell.*Give it time.*Check progress/);
  expect(text()).not.toMatch(/Not checked yet|Checked at/);
  p.drift_view.pill = { level: "medium", source: "monitor", so_far: true };
  p.drift_view.estimate.level = "medium";
  p.drift_view.pill.source = "live";
  emit(p);
  expect(text()).toMatch(/Live estimate.*Slightly off course/);
  p.drift_view.pill.source = "monitor";
  p.reading_reason = "run-disabled";
  emit(p);
  await press("Show technical details");
  expect(text()).toMatch(/turned off.*Live monitor.*Slightly off course/);
  expect(text()).not.toMatch(/Daily checks|Entries read|Last saved check|Give it time/);
});

it("The reader sees a failed check alongside stale status without advice for a superseded goal", () => {
  render();
  const p = sample(12);
  p.session.annotation_revision = 2;
  emit(p);
  expect(text()).toContain("Out of date");
  expect(text()).not.toMatch(/Settle the direction|Check progress again\./);
  p.drift_view.stale = { kind: "work", before: null };
  emit(p);
  expect(text()).not.toContain("Check progress again.");
  p.drift_view.stale = null;
  p.session.annotation_reading_withheld = "The check timed out.";
  emit(p, "failed");
  expect(text()).toMatch(/Out of date.*timed out/);
  p.reading_reason = "daily-cap";
  emit(p, "failed");
  expect(text()).toMatch(/daily limit.*Out of date.*timed out/);
  // A block that is not a pause keeps its one next step above the saved check and offers no press.
  expect((text().match(/Next step/g) ?? []).length).toBeLessThanOrEqual(1);
  expect(text()).not.toMatch(/Last saved check.*Next step/);
  expect(text()).not.toMatch(/Uses AI|Check progress/);
  p.revision_read = 2;
  emit(p, "failed");
  expect(text()).toContain("timed out");
  expect(text()).not.toContain("Uses AI");
  p.reading_job = sample().reading_job;
  emit(p);
  expect(text()).toContain("Cancel");
});

it("The reader never sees a current level for an unreadable, refused, stale or malformed check", () => {
  render();
  const p = ready();
  p.session.state = "ended";
  p.drift_view.stale = { kind: "intent", before: null };
  emit(p);
  expect(text()).toMatch(/Ended.*Out of date/);
  for (const change of [{ annotate: false }, { annotate_unreadable: "  " }]) {
    emit({ ...ready(), ...change });
    expect(text()).toContain("Saved goal unavailable");
  }
  for (const key of ["annotation_reading_refused", "annotation_not_accurate"] as const) {
    const q = ready();
    q.session[key] = true;
    emit(q);
    expect(text()).toContain("withheld");
  }
  const q = ready();
  q.drift_view.malformed = "missing";
  emit(q);
  expect(text()).toContain("withheld");
  q.drift_view.malformed = "";
  q.drift_view.analysis!.withheld = true;
  emit(q);
  expect(text()).not.toContain("On track");
  q.drift_view.analysis!.withheld = false;
  q.drift_view.pill!.source = "monitor";
  emit(q);
  expect(text()).not.toContain("On track");
});

it("The reader gets no spend control without a Claude model or eligibility and no old steps after failure", () => {
  render();
  const p = ready();
  p.reading_route!.model = null;
  emit(p);
  expect(text()).not.toContain("Uses AI");
  p.reading_route = ready().reading_route;
  p.session.reading_eligibility = { ok: false, sentence: "Still running.", until: null, reason: null };
  emit(p);
  expect(text()).toContain("Still running.");
  expect(text()).not.toContain("Uses AI");
  const q = sample(12);
  emit(q, "failed");
  expect(text()).toContain("withheld");
  expect(text()).not.toContain("Check progress again.");
  q.drift_view.lines![0].state = "consistent";
  emit(q);
  expect(text()).not.toContain("Check progress again.");
  q.session.annotation_goal = null;
  q.reading_job = sample().reading_job;
  emit(q);
  expect(button("Edit goal").disabled).toBe(true);
  expect(text()).not.toContain("Settle the direction");
});

const missingNames = ["", undefined, " \t\n ", "\u200b", "\u2060", "\u200c", "\u200d", "\u200c\u200d", "\u00ad",
  " \u0085\u202e ", "\u2800", "\u3164"];

it.each(missingNames)("The reader sees the route destination when the words destination is %j", words_destination => {
  render();
  const p = ready();
  p.reading_route = { ...p.reading_route!, words_destination, destination: "Amazon Bedrock", vendor: "Anthropic" };
  emit(p);
  expect(text()).toContain("A progress check sends your goal and session activity to Amazon Bedrock.");
  expect(button("Check progress again").disabled).toBe(false);
});

it.each(missingNames)("The reader sees the matching running disclosure when the words destination is %j", words_destination => {
  render();
  const p = sample();
  const disclosure = "This check shares only the goal and messages.";
  p.reading_route = { ...p.reading_route!, words_destination, destination: "api.anthropic.com", vendor: "Other", disclosure };
  emit(p);
  expect(text()).toContain(disclosure);
  expect(text()).not.toContain("This check sends data to api.anthropic.com.");
});

it("The reader sees the running disclosure when the words destination matches and the other name is blank", () => {
  render();
  const p = sample();
  p.reading_route!.destination = "   ";
  emit(p);
  expect(text()).toContain(p.reading_route!.disclosure);
});

it.each(missingNames)("The reader gets setup instead of another check when both destination names are %j", async name => {
  render();
  const p = ready();
  const disclosure = "Compass cannot name where your settings send your goal and messages.";
  p.reading_route = { ...p.reading_route!, words_destination: name, destination: name, vendor: "Anthropic", disclosure };
  emit(p);
  expect(text()).toContain("Compass can't start a check because it can't name the destination for your goal and messages.");
  expect(text()).toContain("Choose a CLI provider on the Compass board or follow the board's setup instructions.");
  plainBoardHelp(direction);
  expect(text()).not.toMatch(/Check progress|Uses AI|A progress check sends/);
  expect(view.root.findByType(LivePanel).props.data.actions.check).toBeUndefined();
  await press("What is sent");
  expect(text()).toContain(disclosure);
  expect(text()).not.toContain("activity to Anthropic");
});

it("The reader gets setup before checking a draft when the disclosure names no destination", () => {
  focus = "b";
  render();
  const p = sample(2);
  p.reading_route = { ...p.reading_route!, words_destination: undefined, destination: undefined,
    disclosure: "Compass cannot name the destination." };
  emit(p);
  expect(text()).toContain("Choose a CLI provider on the Compass board");
  expect(text()).not.toMatch(/Check progress|Checking saves this draft|Uses AI/);
});

it.each(missingNames)("The reader sees the running check's own destination when only the vendor matches and both names are %j", name => {
  render();
  const p = sample();
  p.reading_route = { ...p.reading_route!, words_destination: name, destination: name, vendor: "Anthropic",
    disclosure: "Compass cannot name the next destination." };
  emit(p);
  expect(text()).toContain("This check sends data to api.anthropic.com.");
  expect(text()).not.toContain(p.reading_route.disclosure);
});

it("The reader sees clean fallbacks for missing destinations, counts and invalid times", () => {
  render();
  const p = ready();
  p.entries_since = null;
  p.checked_at = 1e20;
  p.reading_route = { ...p.reading_route!, words_destination: "", destination: "", vendor: "" };
  emit(p);
  expect(text()).toContain("Check time unavailable");
  expect(text()).not.toMatch(/to \.|entries since/);
});

it("The reader reconnects after closure and only gets a turn refresh from running to idle", () => {
  render();
  for (status of ["error", "idle"]) {
    render();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(subscriptions).toHaveBeenCalledOnce();
  }
  connection = "closed";
  render();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(subscriptions).toHaveBeenCalledTimes(2);
});

it("The reader never inherits a watch from a different workspace, an invalid tab or a non-Explorer pane", () => {
  focus = "file";
  for (tabState of [{ ...target, workspaceId: "other" }, { ...target, agentId: 42 }]) {
    render();
    expect(text()).toContain("Open an agent");
  }
  focus = "a";
  pane = "main";
  render();
  expect(subscriptions).not.toHaveBeenCalled();
  pane = "explorer";
  render();
  emit(ready());
  render(false, "other");
  expect(text()).toContain("Reading Compass");
});

it("The reader can return to a phone draft over a file without adopting it", () => {
  focus = "b";
  render(true);
  emit(sample(2));
  act(() => view.unmount());
  focus = "file";
  render(true);
  emit(sample(2));
  expect(text()).toContain("Checking saves this draft");
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader sees too early for unfinished work and a retry only when the board offers it", () => {
  render();
  const p = settledSample(12);
  p.drift_view.analysis!.reasons = ["outcome-not-reached"];
  p.next_step = { control: "check-progress", sentence: "Check after another turn." };
  emit(p);
  expect(text()).toMatch(/Too early to tell.*Check after another turn.*Checked at.*Check progress again Uses AI/);
});

it("The reader sees the first watched disclosure through phase changes and never reuses it for a different job", () => {
  render();
  emit();
  const p = sample();
  p.reading_job!.phase = "waiting";
  p.reading_job!.notice = undefined;
  emit(p);
  expect(text()).toMatch(/Waiting for Claude.*To: Anthropic/);
  p.reading_job!.id = "next";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
});

it("The reader sees a vague goal from the published analysis and a clean Codex check without a pill", () => {
  render();
  const p = sample(12);
  p.drift_view.analysis!.reasons = ["goal-unclear"];
  emit(p);
  expect(text()).toContain("Goal too vague to check");
  const q = ready();
  q.session.harness = "codex";
  q.drift_view.analysis = null;
  q.drift_view.pill = null;
  emit(q);
  expect(text()).toContain("No departure found in what Compass read");
});

it("The reader's new request remains pending if an older board rejects Cancel for the same job id", async () => {
  render();
  emit();
  let reject!: () => void;
  invoke.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  await press("Cancel");
  act(() => push({ state: "panel", port: 8102, binding: "b".repeat(64), panel: sample() }));
  const finish = deferReply();
  await press("Cancel");
  await act(async () => reject());
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => finish({ state: "cancelling" }));
  expect(text()).toContain("Cancelling");
});

it("The reader never sees an older watch roll back the revision just saved", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  typeGoal("A newer goal");
  invoke.mockResolvedValueOnce({ state: "saved", revision: 2 });
  await press("Save goal");
  emit(ready());
  expect(text()).not.toContain("Ship the placeholder parser");
  const p = ready();
  p.session.annotation_goal = "A newer goal";
  p.session.annotation_revision = 2;
  emit(p);
  expect(text()).toContain("A newer goal");
});

it("The reader cannot discard a save in the same tap sequence or start a check from a replaced card", async () => {
  render();
  emit(ready());
  const old = button("Check progress again");
  await press("Edit goal");
  const cancel = button("Cancel");
  const save = button("Save goal");
  const finish = deferReply();
  const change = input().onChangeText;
  act(() => { save.onPress(); change("Late text"); cancel.onPress(); });
  expect(input().value).not.toBe("Late text");
  expect(input().editable).toBe(false);
  const p = ready();
  p.session.annotation_revision = 2;
  emit(p);
  await act(async () => { finish({ state: "saved", revision: 2 }); old.onPress(); });
  expect(invoke).toHaveBeenCalledOnce();
});

it.each(["intent", "withdrawn"])("The reader sees no obsolete line advice for a stale %s reading", kind => {
  render();
  const p = sample(12);
  p.drift_view.stale = { kind, before: null };
  emit(p);
  expect(text()).toContain("Out of date");
  expect(text()).not.toContain("Check progress again.");
});

it("The reader only sees route words that match the running job's provider and destination", () => {
  render();
  const p = sample();
  p.reading_job!.provider = "codex";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
  p.reading_job!.id = "next";
  p.reading_job!.provider = "claude";
  p.reading_job!.notice!.provider = "codex";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
  p.reading_job!.id = "mismatch";
  p.reading_job!.notice!.provider = "claude";
  p.reading_route!.destination = "other provider";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
  p.reading_job!.id = "words";
  p.reading_route!.destination = "Anthropic";
  p.reading_route!.words_destination = "other provider";
  emit(p);
  expect(text()).not.toContain("To: Anthropic");
  p.reading_job!.id = "last";
  p.reading_route!.words_destination = "api.anthropic.com";
  emit(p);
  expect(text()).toContain("To: Anthropic");
});

it("The reader waits for the revision reported by the save conflict before comparing goals", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  typeGoal("My goal");
  invoke.mockResolvedValueOnce({ state: "revision-changed", revision: 3 });
  await press("Save goal");
  expect(text()).not.toContain("Ship the placeholder parser");
  await press("Reload goal");
  emit(ready());
  expect(text()).not.toContain("Save goal");
  const p = ready();
  p.session.annotation_revision = 3;
  p.session.annotation_goal = "Third goal";
  emit(p);
  expect(text()).toMatch(/Current goal.*Third goal.*Your edit/);
  expect(input().value).toBe("My goal");
});

const guidance = [
  ["home-missing", "Paseo can't find Compass home.", "Set PASEO_COMPASS_HOME"],
  ["no-board", "No Compass board answered.", "Start Compass on the computer running Paseo's daemon."],
  ["update-compass", "too old for the plugin.", "Update Compass on the computer running Paseo."],
  ["update-plugin", "needs a newer plugin.", "Update the Compass plugin in Paseo."],
  ["starting", "The agent is starting.", "Compass will look for the session when the agent is ready."],
  ["unsupported-provider", "can't check this kind of session yet.", "Open a Claude Code or Codex session."],
  ["not-found", "has not found this session.", "Check that this session appears on the Compass board."],
  ["ambiguous", "more than one possible session.", "Check the session on the Compass board."],
  ["forbidden", "The board refused access.", "Check access on the Compass board."],
  ["changed", "The session, board or check settings changed.", "When the panel reloads, review What is sent before pressing Check progress again."],
  ["unavailable", "Compass is unavailable.", "Compass will read the session again shortly."],
  ["invalid-request", "Compass couldn't identify this session.", "Check the session on the Compass board."],
  ["retry", "changed while Compass was reading it.", "Compass will read the session again shortly."],
];
it.each(guidance)("The reader gets the same single next step on a read or press reporting %s", async (state, why, next) => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state });
  await press("Check progress again");
  for (const source of ["press", "watch"]) {
    if (source === "watch") act(() => push({ state }));
    expect(text()).toContain(why + " Next step " + next);
    expect(text().match(/Next step/g)).toHaveLength(1);
    expect(text()).not.toMatch(/Refresh|Uses AI|On track|Edit goal/);
  }
  expect(invoke).toHaveBeenCalledOnce();
});

it.each(["home-missing", "no-board"])("The reader can identify their setup after %s without starting anything", async state => {
  render(true);
  act(() => push({ state }));
  expect(text()).toContain("Compass checks your agent's work against your goal.");
  expect(text()).toContain("Compass and your sessions must be on the computer running Paseo's daemon.");
  if (state === "home-missing") expect(text()).toContain("COMPASS_HOME or ~/.compass");
  else expect(text()).toContain("open Compass");
  for (const [label, reason, next] of [
    ["Compass isn't installed", "Compass isn't installed.", "Follow the setup guide at github.com/spacedock-dev/compass to start the board."],
    ["Paseo runs in Docker", "can't reach the board from Docker.", "Run Paseo's daemon outside Docker on the computer running Compass."],
    ["Compass runs elsewhere", "on different computers.", "Run Compass on the computer running Paseo's daemon."],
  ]) {
    await press(label);
    act(() => push({ state }));
    expect(text()).toContain(reason + " Next step " + next);
    expect(text().match(/Next step/g)).toHaveLength(1);
    expect(text()).not.toMatch(/open Compass|Compass home defaults/);
    expect(button(label).accessibilityState.selected).toBe(true);
    expect(button(label).accessibilityState.expanded).toBeUndefined();
    const icons = view.root.findAll(n => String(n.type) === "Icon").map(n => n.props.name);
    expect(icons).toEqual(["Check"]);
    await press(label);
    expect(button(label).accessibilityState.selected).toBe(false);
    expect(text()).not.toContain(reason);
  }
  await press("Paseo runs in Docker");
  act(() => push({ state: "update-plugin" }));
  expect(text()).not.toMatch(/Docker|elsewhere|isn't installed/);
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader sees the newest healthy board's port only in technical details without an invented count", async () => {
  render();
  emit(ready());
  expect(text()).not.toContain("8102");
  await press("Show technical details");
  expect(text()).toContain("Board Port 8102 · newest healthy board");
  expect(text()).not.toContain("two boards");
});

it.each([
  ["model-calls-paused", "AI use is paused.", "Resume AI use on the Compass board."],
  ["daily-cap", "You reached the daily limit for checks.", "Wait for the next update."],
  ["run-disabled", "Checks are turned off for this run.", "Restart Compass with checks enabled."],
  ["store-unavailable", "Compass can't show the number of daily checks left.", "Check that Compass can read its saved settings."],
])("The reader keeps the last saved check and one instruction when a press hits %s", async (state, reason, step) => {
  render();
  const p = ready();
  emit(p);
  invoke.mockResolvedValueOnce({ state });
  await press("Check progress again");
  await press("Show technical details");
  expect(view.root.findByType(RenderedPanel).props.data.actions.check).toBeUndefined();
  expect(text()).toContain(reason + " Next step " + step + " Last saved check So far: On track");
  expect(text()).not.toMatch(/Refresh|Uses AI|Edit goal|Daily checks/);
  p.reading_reason = state;
  emit(p);
  expect(text()).toContain(reason + " Next step " + step + " Last saved check So far: On track");
  emit(ready());
  expect(text()).toContain("Check progress again");
  expect(text()).not.toContain(reason);
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader sees the published pause instruction and failure without unrelated advice", () => {
  render();
  const p = sample(14);
  emit(p, "failed");
  expect(text()).toContain(p.session.annotation_reading_withheld);
  expect(text()).not.toMatch(/Last saved check|Uses AI/);
  const q = sample(12);
  q.reading_reason = "daily-cap";
  q.next_step = p.next_step;
  emit(q);
  expect(text()).toContain("Wait for the next update.");
  expect(text()).not.toMatch(/Resume AI|Check progress again|Settle the direction/);
});

it.each([
  ["failed", "couldn't start the check", "Check progress again"],
  ["cancelled", "Check cancelled.", "Check progress again"],
  ["in-flight", "busy with another check", "Refresh"],
  ["revision-changed", "goal changed before the check", "Reload goal"],
])("The reader sees only the current action after a draft press returns %s", async (state, reason, action) => {
  render();
  emit(sample(2));
  invoke.mockResolvedValueOnce({ state });
  await press("Check progress");
  expect(text()).toContain(reason);
  expect(text()).not.toMatch(/Next step|to read the record/);
  expect(button(action).disabled).toBe(false);
  expect(text().includes("Uses AI")).toBe(action === "Check progress again");
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader follows the same existing job through phase changes until a different job appears", async () => {
  render();
  emit(ready());
  const p = sample();
  invoke.mockResolvedValueOnce({ state: "in-flight", job: p.reading_job });
  await press("Check progress again");
  emit(p);
  expect(text()).toContain("A check is already running. Preparing what is sent");
  expect(button("Cancel").disabled).toBe(false);
  p.reading_job = { ...p.reading_job!, id: "replacement" };
  emit(p);
  expect(text()).not.toContain("already running");
});

it.each(["failed", "cancelled"])("The reader sees the board's current advice once after a %s job", stopped => {
  render();
  const p = ready();
  p.session.annotation_reading_withheld = "The check timed out.";
  p.next_step = { sentence: "Lower the limit on the board.", control: "prompt-size" };
  emit(p, stopped);
  expect(text()).toContain(stopped === "failed" ? "The check timed out." : "Check cancelled.");
  expect(text()).toContain("Next step Lower the limit on the board.");
  expect(text()).not.toMatch(/Uses AI|On track|Edit goal/);
  p.next_step = { sentence: "Wait a moment before trying again.", control: "check-progress" };
  emit(p, stopped);
  expect(text()).toMatch(/Wait a moment before trying again.*Check progress again Uses AI/);
});

it("The reader gets the board's failure reason when it arrives after a generic press failure", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "failed" });
  await press("Check progress again");
  const p = ready();
  p.session.annotation_reading_withheld = "The check timed out.";
  p.next_step = { sentence: "Wait briefly before retrying.", control: "check-progress" };
  emit(p, "failed");
  expect(text()).toContain("The check timed out. Next step Wait briefly before retrying.");
  expect(text()).not.toContain("couldn't start");
});

it("The reader can check again when the pause ends before the next poll", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "model-calls-paused" });
  await press("Check progress again");
  emit(ready());
  emit(ready());
  expect(button("Check progress again").disabled).toBe(false);
  expect(text()).not.toContain("paused");
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader sees the pause even without a goal and only the board's step for it", () => {
  render();
  const p = sample(14);
  p.session.annotation_goal = null;
  p.next_step = { sentence: "Resume on the board when ready.", control: "resume-ai" };
  p.session.reading_eligibility!.sentence = p.next_step.sentence;
  emit(p, "failed");
  expect(text()).toContain("AI use is paused. Next step Resume on the board when ready.");
  expect(text()).not.toMatch(/Edit goal|Uses AI/);
});

it("The reader still has an editor for a missing goal when the model is unavailable", () => {
  render();
  const p = ready();
  p.session.annotation_goal = null;
  p.reading_route = null;
  emit(p);
  expect(button("Edit goal").disabled).toBe(false);
});

it("The reader gets one action for an already running check even with no goal and AI paused", () => {
  render();
  const p = sample(14);
  p.session.annotation_goal = null;
  p.reading_job = sample().reading_job;
  emit(p);
  expect(button("Cancel").disabled).toBe(false);
  expect(text()).not.toMatch(/AI use is paused|Next step|Edit goal/);
});

it("The reader sees the latest phase for an existing job and drops its label on a board change", async () => {
  render();
  emit(ready());
  const p = sample();
  invoke.mockResolvedValueOnce({ state: "in-flight", job: p.reading_job });
  await press("Check progress again");
  p.reading_job!.phase = "waiting";
  emit(p);
  expect(text()).toContain("already running. Waiting for Claude");
  act(() => push({ state: "panel", port: 8102, binding: "b".repeat(64), panel: p }));
  expect(text()).not.toContain("already running");
});

it.each([true, false])("The reader sees a published sign-in step for a paused failure without a board detour (eligibility sentence %s)", published => {
  render();
  const p = sample(14);
  p.next_step = { sentence: "Sign in to Claude Code on this machine, then check progress again.", control: null };
  if (published) p.session.reading_eligibility!.sentence = p.next_step.sentence;
  else p.session.reading_eligibility = { ok: true, reason: null, until: null, sentence: null };
  emit(p, "failed");
  expect(text()).toContain("AI use is paused. Next step " + p.next_step.sentence);
  expect(text()).not.toMatch(/Resume AI|Uses AI/);
  expect(text()).not.toContain(direction);
});

it("The reader sees a new board policy immediately after a different press refusal", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "daily-cap" });
  await press("Check progress again");
  const p = sample(14);
  p.next_step = { sentence: "Resume AI on the board when ready.", control: "resume-ai" };
  p.session.reading_eligibility!.sentence = p.next_step.sentence;
  emit(p, "failed");
  expect(text()).toContain("AI use is paused. Next step Resume AI on the board when ready.");
  expect(text()).not.toMatch(/daily limit|Uses AI/);
});

function previousAttempt() {
  const p = settledSample(14);
  p.session.reading_eligibility = ready().session.reading_eligibility;
  p.reading_reason = "";
  p.next_step = { sentence: "Try again.", control: "check-progress" };
  return p;
}

it.each(["idle", "reconnect"])("The reader sees a press refusal across a watch refresh on %s", async cause => {
  render();
  emit(ready());
  const finish = deferReply();
  await press("Check progress again");
  if (cause === "idle") status = "idle";
  else connection = "error";
  render();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(subscriptions).toHaveBeenCalledTimes(2);
  await act(async () => finish({ state: "no-board" }));
  expect(text()).toContain("No Compass board answered. Next step Start Compass");
  expect(text()).not.toMatch(/Uses AI|On track|Check progress/);
});

it("The reader keeps settling guidance across an old failure until the board records another attempt", async () => {
  render();
  emit(previousAttempt(), "failed");
  invoke.mockResolvedValueOnce({ state: "failed", reason: "settling" });
  await press("Check progress again");
  const p = previousAttempt();
  emit(p, "failed");
  expect(text()).toContain("Wait for the session to settle");
  expect(text()).not.toContain("Nothing was sent or spent");
  p.session.annotation_reading_withheld_at! += 10;
  emit(p, "failed");
  expect(text()).toContain("Nothing was sent or spent");
  expect(text()).not.toContain("Wait for the session");
});

it.each(["in-flight", "revision-changed"])("The reader keeps the non-spending action for %s when a failure arrives", async state => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state });
  await press("Check progress again");
  emit({ ...previousAttempt(), checked_at: ready().checked_at }, "failed");
  expect(text()).toContain(state === "in-flight" ? "Refresh" : "Reload goal");
  expect(text()).not.toMatch(/Nothing was sent|Uses AI/);
});

it("The reader sees a limit on retry without the prior attempt's failure", async () => {
  render();
  emit(previousAttempt(), "failed");
  invoke.mockResolvedValueOnce({ state: "daily-cap" });
  await press("Check progress again");
  expect(text()).toContain("daily limit");
  expect(text()).not.toMatch(/Nothing was sent|Uses AI/);
  emit(previousAttempt(), "failed");
  expect(text()).not.toMatch(/Nothing was sent|Uses AI/);
});

it("The reader keeps the saved result when a pause replaces a busy message", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "in-flight" });
  await press("Check progress again");
  emit({ ...ready(), reading_reason: "model-calls-paused" });
  expect(text()).toMatch(/AI use is paused.*Last saved check So far: On track/);
  expect(text()).not.toMatch(/busy|Refresh|Uses AI/);
});

it.each(["before", "after"])("The reader sees a newer saved check published %s a failed RPC returns", async order => {
  render();
  emit(ready());
  const finish = deferReply();
  await press("Check progress again");
  const p = ready();
  p.checked_at! += 60;
  p.drift_view.pill!.level = "high";
  p.drift_view.analysis!.level = "high";
  if (order === "before") emit(p);
  await act(async () => finish({ state: "failed" }));
  if (order === "after") emit(p);
  expect(text()).toContain("Off course");
  expect(text()).not.toContain("couldn't start");
});

it.each(["job", "binding", "resume"])("The reader leaves a busy refusal behind on a change of %s", async change => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "in-flight" });
  await press("Check progress again");
  const panel = change === "job" ? sample() : ready();
  if (change === "resume") panel.session.resume_id = "replacement";
  act(() => push({ state: "panel", port: 8102, binding: change === "binding" ? "b".repeat(64) : binding, panel }));
  expect(text()).not.toMatch(/busy|Refresh/);
  expect(button(change === "job" ? "Cancel" : "Check progress again").disabled).toBe(false);
});

it.each(["press", "watch"])("The reader cannot reuse a check button disabled by a %s policy", async source => {
  render();
  emit(ready());
  const retained = button("Check progress again").onPress;
  if (source === "press") {
    invoke.mockResolvedValueOnce({ state: "model-calls-paused" });
    await press("Check progress again");
  } else emit({ ...ready(), reading_reason: "daily-cap" });
  expect(text()).not.toContain("Uses AI");
  await act(async () => retained());
  expect(invoke).toHaveBeenCalledTimes(source === "press" ? 1 : 0);
});

it.each(["binding", "port", "resume"])("The reader must reopen technical details after a change of %s with the same short ID", async change => {
  render();
  emit(ready());
  await press("Show technical details");
  const panel = ready();
  if (change === "resume") panel.session.resume_id = "replacement";
  act(() => push({ state: "panel", port: change === "port" ? 8103 : 8102, binding: change === "binding" ? "b".repeat(64) : binding, panel }));
  expect(button("Show technical details").accessibilityState.expanded).toBe(false);
  expect(text()).not.toContain("Provider session");
});

it.each([
  ["settling", "Wait for the session to settle"],
  ["stop-settling", "Wait a few seconds"],
  ["turn-stop", "Check progress while the session is working, or after it ends."],
  ["idle-unknown", "Check progress while the session is working, or after it ends."],
  ["unobservable", "Check progress while the session is working."],
  ["revision-after-end", "Resume the session and let it do some work"],
])("The reader gets the same guidance on press and poll for %s", async (reason, next) => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "failed", reason });
  await press("Check progress again");
  expect(text()).toContain(next);
  const p = ready();
  if (reason === "settling") p.session.state = "ended";
  p.session.reading_eligibility = { ok: false, until: null, reason, sentence: "Published reason." };
  emit(p);
  expect(text()).toContain("Published reason. Next step " + next);
  expect(text()).not.toMatch(/finish a turn|Uses AI/);
});

it.each(["goal-editor", "check-progress"])("The reader gets no instruction to use the hidden %s control while paused", control => {
  render();
  emit({ ...sample(14), next_step: { control, sentence: "Use the hidden control." } }, "failed");
  expect(text()).toContain("Resume AI use on the Compass board.");
  expect(text()).not.toMatch(/hidden control|Edit goal|Uses AI/);
});

it("The reader gets an explanation and one step for an unknown refusal", () => {
  render();
  act(() => push({ state: "unknown-reason" }));
  expect(text()).toContain("Compass couldn't read this session. Next step Check the Compass board.");
});

it("The reader sees no line advice from a prior result after a failed retry", async () => {
  render();
  const p = settledSample(12);
  p.next_step = { sentence: "Try the check.", control: "check-progress" };
  emit(p);
  expect(text()).toContain("Check progress again.");
  invoke.mockResolvedValueOnce({ state: "failed" });
  await press("Check progress again");
  expect(text()).not.toContain("Check progress again.");
});

it("The reader cannot check a draft that has no route", () => {
  render();
  emit({ ...sample(2), reading_route: null });
  expect(text()).toContain("No check model");
  expect(text()).not.toContain("Uses AI");
});

it("The reader sees a new job they started without an existing-job label after a poll", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
  await press("Check progress again");
  emit(sample());
  expect(text()).toContain("Preparing what is sent");
  expect(text()).not.toContain("already running");
});

it("The reader sees only Reload goal for a refused draft during a pause", async () => {
  render();
  emit(sample(2));
  invoke.mockResolvedValueOnce({ state: "adoption-refused" });
  await press("Check progress");
  emit({ ...sample(2), reading_reason: "model-calls-paused" });
  expect(button("Reload goal").disabled).toBe(false);
  expect(text()).not.toMatch(/Is it on track|Resume AI|Uses AI/);
});

it("The reader gets the board's resume instruction with a saved result and no failure", () => {
  render();
  emit({ ...ready(), reading_reason: "model-calls-paused", next_step: { control: "resume-ai", sentence: "Resume on this board." } });
  expect(text()).toContain("Next step Resume on this board. Last saved check So far: On track");
});

it("The reader sees the published daily limit immediately after a pause refusal", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "model-calls-paused" });
  await press("Check progress again");
  emit({ ...ready(), reading_reason: "daily-cap", checks_left: 0 });
  expect(text()).toContain("daily limit");
  expect(text()).not.toMatch(/Resume AI|Uses AI/);
});

it("The reader keeps a policy refusal free of an old failure even after the policy is confirmed", async () => {
  render();
  emit(previousAttempt(), "failed");
  invoke.mockResolvedValueOnce({ state: "daily-cap" });
  await press("Check progress again");
  const p = { ...previousAttempt(), reading_reason: "daily-cap" };
  emit(p, "failed");
  expect(text()).not.toContain("Nothing was sent");
  p.session.annotation_reading_withheld_at! += 30;
  emit(p, "failed");
  expect(text()).toMatch(/daily limit.*Nothing was sent/);
});

it("The reader keeps a new result when the first stored check arrives during a delayed draft refusal", async () => {
  render();
  emit(sample(2));
  const finish = deferReply();
  await press("Check progress");
  const p = sample(2);
  p.checked_at = 100;
  emit(p);
  await act(async () => finish({ state: "adoption-refused" }));
  expect(text()).not.toContain("draft changed");
});

it("The reader keeps the current refusal when an old failure disappears without a new check", async () => {
  render();
  emit(previousAttempt(), "failed");
  invoke.mockResolvedValueOnce({ state: "failed", reason: "settling" });
  await press("Check progress again");
  emit({ ...ready(), checked_at: previousAttempt().checked_at });
  expect(text()).toContain("Wait for the session to settle");
});

it("The reader keeps a published pause if a late press returns a generic error", async () => {
  render();
  emit(ready());
  const finish = deferReply();
  await press("Check progress again");
  emit({ ...ready(), reading_reason: "model-calls-paused" });
  await act(async () => finish({ state: "failed" }));
  expect(text()).toMatch(/paused.*Last saved check So far: On track/);
  expect(text()).not.toContain("couldn't start");
});

it("The reader keeps the last saved check when a delayed busy reply follows a board limit", async () => {
  render();
  emit(ready());
  const finish = deferReply();
  await press("Check progress again");
  emit({ ...ready(), reading_reason: "daily-cap" });
  await act(async () => finish({ state: "in-flight" }));
  expect(text()).toMatch(/daily limit.*Last saved check So far: On track/);
  expect(text()).not.toContain("busy");
});

it("The reader sees only the policy when a settling attempt is followed by the same old failure and a pause", async () => {
  render();
  emit(previousAttempt(), "failed");
  invoke.mockResolvedValueOnce({ state: "failed", reason: "settling" });
  await press("Check progress again");
  emit({ ...previousAttempt(), reading_reason: "model-calls-paused" }, "failed");
  expect(text()).toContain("AI use is paused");
  expect(text()).not.toMatch(/Nothing was sent|settle/);
});

it("The reader sees a newer recorded cancellation even when a late press reports settling", async () => {
  render();
  emit(previousAttempt(), "failed");
  const finish = deferReply();
  await press("Check progress again");
  const p = previousAttempt();
  p.session.annotation_reading_withheld_at! += 15;
  emit(p, "cancelled");
  await act(async () => finish({ state: "failed", reason: "settling" }));
  expect(text()).toContain("Check cancelled.");
  expect(text()).not.toContain("settle");
});

it("The reader keeps Out of date without a previous failure when a retry hits the limit", async () => {
  render();
  const p = previousAttempt();
  p.drift_view.stale = { kind: "work", before: 90 };
  emit(p, "failed");
  invoke.mockResolvedValueOnce({ state: "daily-cap" });
  await press("Check progress again");
  expect(text()).toMatch(/daily limit.*Out of date/);
  expect(text()).not.toContain("Nothing was sent");
});

it("The reader cannot dispatch a retained press in the same update as a pause", async () => {
  render();
  emit(ready());
  const retained = button("Check progress again").onPress;
  await act(async () => {
    push({ state: "panel", port: 8102, binding, panel: { ...ready(), reading_reason: "model-calls-paused" } });
    await retained();
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader sees the new job finish without keeping its already-running label or Cancel", async () => {
  render();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "in-flight", job: sample().reading_job });
  await press("Check progress again");
  emit(sample());
  emit(ready());
  expect(text()).toContain("On track");
  expect(text()).not.toMatch(/already running|Cancel/);
});

it("The reader keeps the saved result if a press disconnects after a pause arrives", async () => {
  render();
  emit(ready());
  let reject!: () => void;
  invoke.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  await press("Check progress again");
  emit({ ...ready(), reading_reason: "model-calls-paused" });
  await act(async () => reject());
  expect(text()).toMatch(/paused.*Last saved check So far: On track/);
  expect(text()).not.toContain("couldn't confirm");
});

it("The reader can finish saving when another check completes without changing the goal", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  const finish = deferReply();
  await press("Save goal");
  const p = ready();
  p.checked_at! += 45;
  emit(p);
  expect(button("Save goal").disabled).toBe(true);
  await act(async () => finish({ state: "save-refused" }));
  expect(text()).toContain("couldn't save");
});

it("The reader cannot reuse a removed press even after checking becomes available again", async () => {
  render();
  emit(ready());
  const retained = button("Check progress again").onPress;
  emit({ ...ready(), reading_reason: "daily-cap" });
  emit(ready());
  await act(async () => retained());
  expect(invoke).not.toHaveBeenCalled();
  expect(button("Check progress again").disabled).toBe(false);
});

it("The reader sees the first timestamped result replace a refusal even at time zero", async () => {
  render();
  emit({ ...ready(), checked_at: null });
  invoke.mockResolvedValueOnce({ state: "failed" });
  await press("Check progress again");
  expect(text()).toContain("couldn't start");
  emit({ ...ready(), checked_at: 0 });
  expect(text()).toContain("On track");
  expect(text()).not.toContain("couldn't start");
});

function uncertain() {
  const p = sample(12);
  Object.assign(p.drift_view, { unsettled: false, unsettled_count: 0,
    analysis: { level: "not_enough", withheld: true, reasons: ["line-not-shown-by-a-check"] } });
  p.next_step = { control: "goal-editor", sentence: "Edit the goal to say what done looks like." };
  return p;
}

it("The reader learns a check cited no departure only from the explicit board signal", () => {
  render();
  const p = uncertain();
  for (const flag of [undefined, false, true]) {
    emit(panelSchema.parse({ ...p, no_departure_cited: flag }));
    expect(text()).toContain("Can't tell");
    expect(text().includes("The check cited no departure.")).toBe(flag === true);
  }
  p.no_departure_cited = true;
  p.drift_view.failed_check = true;
  emit(p);
  expect(text()).not.toContain("The check cited no departure");
  expect(text()).toContain(p.next_step!.sentence);
});

it("The reader can retry a saved Can't tell beside Edit without changing the goal", async () => {
  render();
  emit(uncertain());
  expect(text()).toContain("Edit goal Check progress again Uses AI");
  invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
  await press("Check progress again");
  expect(invoke).toHaveBeenCalledWith("press", { ...target, binding, evidence: expect.any(String), revision: 1 });
  expect(text()).toContain("Cancel");
});

it("The reader can still edit a goal when destination setup replaces the retry beside Edit", () => {
  render();
  const p = uncertain();
  p.reading_route = { ...p.reading_route!, words_destination: "", destination: "" };
  emit(p);
  expect(button("Edit goal").disabled).toBe(false);
  expect(text()).toContain("Choose a CLI provider on the Compass board");
  expect(text()).not.toMatch(/Check progress|Uses AI/);
});

it("The reader cannot retry a draft, pause, ineligible check or unsettled direction beside Edit", () => {
  render();
  const p = uncertain();
  for (const next of [
    { ...p, session: { ...p.session, annotation_goal: null }, draft: sample(2).draft },
    { ...p, reading_reason: "model-calls-paused" },
    { ...p, session: { ...p.session, reading_eligibility: { ok: false, reason: null, until: null, sentence: "Wait." } } },
    { ...p, drift_view: { ...p.drift_view, unsettled: true } },
    { ...p, drift_view: { ...p.drift_view, unsettled_count: 1 } },
    { ...p, drift_view: { ...p.drift_view, analysis: sample(12).drift_view.analysis } },
  ]) {
    emit(next);
    expect(text()).not.toContain("Uses AI");
  }
});

it.each([[0, "under 1 min"], [3900, "1 h 5 min"]])(
  "The reader sees %i seconds to the session's own last activity even while a child works", (seconds, span) => {
    render(true);
    const p = sample(11);
    for (const state of ["idle", "working"]) {
      p.session.state = state;
      emit(panelSchema.parse({ ...p, start_to_last_activity_seconds: seconds }));
      expect(text()).toContain("At a glance Start to last recorded activity " + span + " Files changed 1");
      expect(text()).not.toContain("Running for");
    }
    emit(panelSchema.parse({ ...p, start_to_last_activity_seconds: null }));
    expect(text()).toContain("Running for Unavailable Files changed 1");
  });

const boardKeepReview = "You sent a later message. If it changes your goal, edit the goal to include it. If it doesn't, keep the goal on the Compass board.";

function reviewPanel(index = 12) {
  const p = sample(index);
  p.keep_goal = JSON.parse(readFileSync(new URL("./fixtures/keep-goal.json", import.meta.url), "utf8"));
  const messages = p.keep_goal!.messages;
  messages.unshift({ ...messages[0], fact_id: "first", text: "Check the invoices. ".repeat(18) + "\nLeave CSV alone." });
  p.drift_view.unsettled_count = messages.length;
  return p;
}

it("The reader sees every later message in full and keeps the displayed review once without a check", async () => {
  render(true);
  const p = reviewPanel();
  emit(p);
  const offer = p.keep_goal!;
  for (const message of offer.messages) {
    const node = view.root.find(n => String(n.type) === "Text" && n.props.children === message.text);
    expect(node.props.numberOfLines).toBeUndefined();
  }
  expect(text()).toContain(offer.sentence);
  expect(text()).toMatch(/Leave CSV alone.*Now add tests.*Edit goal Keep goal/);
  expect(text()).not.toMatch(/on the Compass board|Uses AI/);
  const keep = button("Keep goal").onPress;
  invoke.mockResolvedValueOnce({ state: "kept" });
  await act(async () => { keep(); keep(); });
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("keep", { ...target, binding, goal: p.session.annotation_goal, review: offer });
  expect(subscriptions).toHaveBeenCalledTimes(2);
  expect(text()).toContain("Reading Compass");
  emit(ready());
  expect(text()).not.toContain("Keep goal");
});

function staleReview() {
  const p = reviewPanel(10);
  p.reading_reason = "";
  p.reading_job = null;
  p.session.reading_eligibility = ready().session.reading_eligibility;
  p.next_step = sample(11).next_step;
  return p;
}

it("The reader can settle a message before a first check or a retry", () => {
  render();
  const p = reviewPanel();
  p.drift_view.reading = false;
  p.drift_view.analysis = null;
  p.next_step = { control: null, sentence: "Check progress to read the record against your goal." };
  for (const next of [p, staleReview(), reviewPanel(13)]) {
    emit(next);
    expect(text()).toContain("Settle your message first.");
    expect(text()).not.toMatch(/Uses AI|Check progress to read|Check progress again for/);
    expect(button("Keep goal").disabled).toBe(false);
    expect(view.root.findAllByProps({ accessibilityLabel: "Edit goal" })).toHaveLength(1);
  }
  emit(reviewPanel(14));
  expect(text()).not.toContain("Keep goal");
  expect(text()).toContain("Resume AI use");
});

it("The reader stays on the board path for an old board, a draft or an incomplete Keep review", () => {
  render();
  const p = reviewPanel();
  const offer = p.keep_goal!;
  const [first, last] = offer.messages;
  const request = offer.request;
  const fallback = (change: object) => {
    emit(panelSchema.parse({ ...p, ...change }));
    expect(text()).toContain(p.next_step!.sentence);
    expect(text()).not.toMatch(/Keep goal|Leave CSV alone|Uses AI/);
  };
  fallback({ keep_goal: undefined });
  fallback({ session: { ...p.session, annotation_goal: null }, draft: sample(2).draft });
  fallback({ session: { ...p.session, annotation_goal: " " } });
  fallback({ drift_view: { ...p.drift_view, unsettled: false } });
  fallback({ drift_view: { ...p.drift_view, revision: 2 } });
  for (const change of [
    { cut: true }, { sentence: undefined }, { sentence: " " }, { messages: [first] }, { messages: [first, first] },
    { messages: [{ ...first, text: " " }, last] }, { messages: [{ ...first, cut: true }, last] },
    { messages: [{ ...first, at: first.at + 1 }, last] }, { messages: [{ ...first, at: 0 }, last] },
    { messages: [{ ...first, fact_id: "" }, last] }, { request: undefined },
    ...[{ sid: "other" }, { harness: "codex" }, { expected_revision: 2 }, { settle_through: last.at + 1 },
      { paseo_keep: "bad" }, { goal: "edit" }].map(delta => ({ request: { ...request, ...delta } })),
  ]) fallback({ keep_goal: { ...offer, ...change } });
});

it.each(["keep-refused", "changed", "unavailable", "lost"])(
  "The reader returns to the board path after the %s Keep reply without replaying it", async state => {
    render();
    const p = reviewPanel();
    emit(p);
    if (state === "lost") invoke.mockRejectedValueOnce(new Error("closed"));
    else invoke.mockResolvedValueOnce({ state, reason: state === "keep-refused" ? "Read the new message first." : undefined });
    await press("Keep goal");
    emit(p);
    expect(text()).toContain(p.next_step!.sentence);
    expect(text()).toContain(state === "keep-refused" ? "Read the new message first." : "Compass couldn't confirm");
    expect(text()).not.toMatch(/Keep goal|Uses AI/);
    expect(button("Edit goal").disabled).toBe(false);
    expect(invoke).toHaveBeenCalledOnce();
  });

it("The reader cannot reuse Keep after an edit, changed messages, a different session or a refusal", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  const old = button("Keep goal").onPress;
  await press("Edit goal");
  await act(async () => { old(); });
  await press("Cancel");
  const before = button("Keep goal").onPress;
  const changed = reviewPanel();
  changed.keep_goal!.messages[0].text = "New message";
  act(() => {
    push({ state: "panel", port: 8102, binding, panel: changed });
    before();
  });
  expect(text()).toContain("New message");
  const prior = button("Keep goal").onPress;
  focus = "b";
  render();
  emit(p);
  await act(async () => { old(); before(); prior(); });
  expect(invoke).not.toHaveBeenCalled();
  const stale = button("Keep goal").onPress;
  invoke.mockResolvedValueOnce({ state: "changed" });
  await press("Keep goal");
  await act(async () => { stale(); });
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader gets a board path with the refusal even when the other step only mentions editing", async () => {
  render();
  const p = reviewPanel(13);
  emit(p);
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The messages changed." });
  await press("Keep goal");
  expect(text()).toContain("The messages changed. Review the messages on the Compass board.");
  expect(text()).toContain(p.next_step!.sentence);
});

it("The reader cannot edit during Keep and a late refusal cannot replace another revision", async () => {
  render();
  emit(reviewPanel());
  let finish!: (answer: object) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press("Keep goal");
  expect(button("Keep goal").disabled).toBe(true);
  expect(button("Edit goal").disabled).toBe(true);
  const p = reviewPanel();
  p.session.annotation_revision = p.drift_view.revision = p.keep_goal!.request.expected_revision = 2;
  emit(p);
  await act(async () => { finish({ state: "keep-refused", reason: "Old refusal" }); });
  expect(text()).not.toContain("Old refusal");
  expect(button("Keep goal").disabled).toBe(false);
});

it("The reader gets Keep goal instead of the retry offered for Can't tell", () => {
  render();
  const p = reviewPanel();
  p.next_step = { control: "check-progress", sentence: "Try the check again." };
  emit(p);
  expect(text()).toContain("Edit goal Keep goal");
  expect(text()).not.toMatch(/Try the check again|Uses AI/);
});

it.each(["unwithheld", "Codex", "missing analysis", "unknown failure"])(
  "The reader gets no uncited explanation for %s despite a contradictory signal", state => {
    render();
    const p = uncertain();
    p.no_departure_cited = true;
    if (state === "Codex") {
      p.session.harness = p.drift_view.harness = "codex";
      p.drift_view.lines = [{ state: "cant-tell" }];
    } else if (state === "unwithheld") p.drift_view.analysis!.withheld = false;
    else if (state === "unknown failure") delete p.drift_view.failed_check;
    else delete p.drift_view.analysis;
    emit(panelSchema.parse(p));
    expect(text()).toContain("Can't tell");
    expect(text()).not.toContain("The check cited no departure.");
  });

it.each(["eligibility", "words", "unsettled", "count", "analysis", "all direction fields"])(
  "The reader cannot retry beside Edit without confirmed %s", missing => {
    render();
    const p = uncertain();
    if (missing === "eligibility") p.session.reading_eligibility = null;
    if (missing === "words") p.session.annotation_goal = "  ";
    if (missing === "unsettled") delete p.drift_view.unsettled;
    if (missing === "count") delete p.drift_view.unsettled_count;
    if (missing === "analysis") delete p.drift_view.analysis;
    if (missing === "all direction fields") {
      p.next_step = sample(12).next_step;
      delete p.drift_view.analysis;
      delete p.drift_view.unsettled;
      delete p.drift_view.unsettled_count;
    }
    emit(panelSchema.parse(p));
    expect(text()).toContain(p.next_step!.sentence);
    expect(text()).not.toContain("Uses AI");
  });

it.each(["ended", "end time", "running"])("The reader ignores a quiet span that conflicts with %s", state => {
  render();
  const p = sample(11);
  p.start_to_last_activity_seconds = 120;
  if (state === "ended") p.session.state = "ended";
  if (state === "end time") p.session.ended_at = 1790218900;
  if (state === "running") p.running_for_seconds = 600;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Running for " + (state === "running" ? "10 min" : "Unavailable"));
  expect(text()).not.toContain("Start to last recorded activity");
});

it.each(["same", "words", "tied message", "digest", "goal", "revision"])(
  "The reader releases Keep on the original control after a watch update (%s)", async change => {
    render(true);
    const p = reviewPanel();
    emit(p);
    // Pressable uses its latest handler on release if the responder is still mounted.
    const control = () => view.root.findByProps({ accessibilityLabel: "Keep goal", accessibilityRole: "button" });
    const pressed = control();
    const next = structuredClone(p);
    const offer = next.keep_goal!;
    if (change === "words") offer.messages[0].text = "Leave the files alone.";
    if (change === "tied message") {
      offer.messages.push({ ...offer.messages[1], fact_id: "another", text: "Skip tests." });
      next.drift_view.unsettled_count = 3;
    }
    if (change === "digest") offer.request.paseo_keep = "1".repeat(64);
    if (change === "goal") next.session.annotation_goal = "Only edit documentation.";
    if (change === "revision") next.session.annotation_revision = next.drift_view.revision = offer.request.expected_revision = 2;
    emit(next);
    if (control() === pressed) {
      invoke.mockResolvedValueOnce({ state: "kept" });
      await act(async () => { pressed.props.onPress(); });
    }
    expect(invoke).toHaveBeenCalledTimes(change === "same" ? 1 : 0);
    if (change !== "same") expect(button("Keep goal").disabled).toBe(false);
  });

it("The reader can open goal history beside a Keep offer before the first check", async () => {
  render();
  const p = reviewPanel();
  p.session.annotation_revision = p.drift_view.revision = p.keep_goal!.request.expected_revision = 2;
  p.goal_history = [{ goal: "First goal", source: "typed", at: 10, source_at: null }];
  p.checked_at = p.revision_read = p.next_step = null;
  p.drift_view.reading = false;
  p.drift_view.analysis = null;
  emit(p);
  expect(view.root.findAllByProps({ accessibilityLabel: "Edit goal" })).toHaveLength(1);
  await press("Goal history · 1");
  expect(text()).toContain("First goal");
  expect(button("Keep goal").disabled).toBe(false);
});

it.each(["unavailable", "paused", "unknown direction", "unavailable view"])(
  "The reader retains the board's refusal across a poll that is %s", async state => {
    render();
    const p = reviewPanel();
    emit(p);
    invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "Read this again." });
    await press("Keep goal");
    if (state === "unavailable") act(() => push({ state: "unavailable" }));
    if (state === "paused") {
      emit({ ...p, reading_reason: "model-calls-paused" });
      expect(text()).toContain("AI use is paused.");
      expect(text()).toContain("Read this again.");
      expect(text()).toContain(p.next_step!.sentence);
      expect(text()).not.toMatch(/Keep goal|Uses AI/);
    }
    if (state === "unavailable view") {
      const unavailable = ready();
      unavailable.drift_view.state = "unavailable";
      emit(unavailable);
    }
    if (state === "unknown direction") emit({ ...p, keep_goal: undefined, drift_view: {
      ...p.drift_view, unsettled: undefined, unsettled_count: undefined,
    } });
    emit(p);
    expect(text()).toContain("Read this again.");
    expect(text()).toContain(p.next_step!.sentence);
    expect(text()).not.toContain("Keep goal");
    expect(invoke).toHaveBeenCalledOnce();
  });

it.each(["settlement", "revision", "job", "board", "reload", "local check"])(
  "The reader sees the refusal without a board step until a new %s", async change => {
    render();
    const p = reviewPanel();
    p.next_step = null;
    emit(p);
    invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "Read this again." });
    await press("Keep goal");
    expect(text()).toContain("Read this again. Review the messages on the Compass board.");
    if (change === "settlement") {
      emit(ready());
      expect(text()).toContain("On track");
      expect(text()).not.toMatch(/Read this again|Review the messages|Next step/);
    }
    if (change === "local check") {
      emit({ ...settledSample(12), next_step: { control: "check-progress", sentence: "Try again." } });
      invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
      await press("Check progress again");
      expect(text()).toContain("Cancel");
    }
    if (change === "job") emit({ ...p, reading_job: sample().reading_job });
    if (change === "revision") p.session.annotation_revision = p.drift_view.revision = p.keep_goal!.request.expected_revision = 2;
    if (change === "board") {
      act(() => push({ state: "unavailable" }));
      act(() => push({ state: "panel", port: 8103, binding, panel: p }));
      expect(button("Keep goal").disabled).toBe(false);
    }
    if (change === "reload") {
      await press("Edit goal");
      invoke.mockResolvedValueOnce({ state: "saved", revision: 1 });
      await press("Save goal");
    }
    emit(p);
    expect(text()).not.toContain("Read this again.");
    expect(button("Keep goal").disabled).toBe(false);
  });

it("The reader cannot open an editor when a poll removes a pending Keep offer", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  const edit = button("Edit goal").onPress;
  let finish!: (answer: object) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press("Keep goal");
  emit({ ...p, keep_goal: undefined });
  expect(button("Edit goal").disabled).toBe(true);
  emit({ ...p, keep_goal: undefined, next_step: null });
  expect(button("Edit goal").disabled).toBe(true);
  act(() => { edit(); });
  expect(view.root.findAllByProps({ multiline: true })).toHaveLength(0);
  await act(async () => { finish({ state: "changed" }); });
  expect(button("Edit goal").disabled).toBe(false);
});

it("The reader cannot release Keep as Edit opens in the same turn", () => {
  render();
  emit(reviewPanel());
  const keep = button("Keep goal").onPress;
  act(() => { button("Edit goal").onPress(); keep(); });
  expect(invoke).not.toHaveBeenCalled();
});

it("The reader settles a later message before checking stale work, even without a usable review", async () => {
  render();
  const p = staleReview();
  emit(p);
  expect(text()).toMatch(/Out of date.*earlier work.*Settle your message first.*Edit goal Keep goal/);
  expect(text()).not.toMatch(/work has changed|Check progress again for|Run a check that shows|Uses AI/);
  expect(view.root.findByType(LivePanel).props.data.actions.check).toBeUndefined();
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "Still open." });
  await press("Keep goal");
  expect(text()).toMatch(/Still open.*Review the messages on the Compass board/);
  expect(text()).not.toMatch(/Uses AI|Keep goal/);
  Object.assign(p.drift_view, { unsettled: false, unsettled_count: 0 });
  emit(p);
  expect(button("Check progress again").disabled).toBe(false);
});

it("The reader gets board guidance when only the open message count remains", () => {
  render();
  const p = sample(11);
  delete p.drift_view.unsettled;
  emit(p);
  expect(text()).toContain("Settle your message first. Review the messages on the Compass board.");
  expect(text()).not.toMatch(/Uses AI|Check progress again|Run a check that shows/);
});

it("The reader sees the local retry time after a press and the updated time on the next watch", async () => {
  render();
  emit(ready());
  vi.setSystemTime(new Date(2030, 0, 1, 7, 30));
  const retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
  invoke.mockResolvedValueOnce({ state: "daily-cap", retry_at });
  await press("Check progress again");
  expect(text()).toContain("You can check progress again at 08:05.");
  emit(panelSchema.parse({ ...ready(), reading_reason: "daily-cap", retry_at: retry_at + 60 }));
  expect(text()).toContain("You can check progress again at 08:06.");
  expect(text()).not.toMatch(/08:05|Wait for the next update|Uses AI/);
  emit(panelSchema.parse({ ...ready(), reading_reason: "daily-cap", retry_at: "bad" }));
  expect(text()).toContain("Wait for the next update.");
});

it("The reader can tell disabled goals from a store notice and an older board", () => {
  render();
  emit(panelSchema.parse({ ...ready(), annotate: false, goals_off: true }));
  expect(text()).toContain("Goals are off for this Compass run. Next step Restart Compass without --no-annotations to turn goals back on.");
  expect(text()).not.toMatch(/Saved goal unavailable|Edit goal|Uses AI/);
  const notice = "Cannot read goals. Restore the saved file.";
  emit({ ...ready(), annotate_unreadable: notice });
  expect(text().split(notice)).toHaveLength(2);
  expect(text()).not.toMatch(/Next step|Saved goal unavailable|Edit goal|Uses AI/);
  emit({ ...ready(), annotate: false });
  expect(text()).toContain("Saved goal unavailable Next step Check that Compass can read its saved goals.");
  emit(ready());
  expect(text()).toContain("Edit goal");
});

it("The reader sees no monitoring promise or raw monitor level while reading a saved check", () => {
  render();
  const p = ready();
  p.drift_view.live_on = true;
  p.live_monitor = { on: true, level: { level: "high" } };
  emit(p);
  expect(text()).toContain("On track");
  expect(text()).not.toMatch(/Live monitor|while you view|Off course/);
});

it("The reader gets board advice for a review without a saved revision", () => {
  render();
  const p = reviewPanel();
  p.revision_read = p.session.annotation_revision = p.drift_view.revision = p.keep_goal!.request.expected_revision = 0;
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step!.sentence);
  expect(text()).not.toContain("Keep goal");
});

it("The reader receives no Keep action while editing, paused, checking or looking at a failed check", async () => {
  render();
  const p = reviewPanel();
  p.next_step = { control: "check-progress", sentence: "Try again." };
  emit(p);
  const published = () => view.root.findByType(LivePanel).props.data.actions.keep;
  expect(published()).toBeTypeOf("function");
  await press("Edit goal");
  expect(published()).toBeUndefined();
  await press("Cancel");
  emit({ ...p, reading_reason: "model-calls-paused" });
  expect(published()).toBeUndefined();
  emit({ ...p, drift_view: { ...p.drift_view, unsettled: false, unsettled_count: 0 } });
  invoke.mockResolvedValueOnce({ state: "failed" });
  await press("Check progress again");
  emit(p);
  expect(published()).toBeUndefined();
  emit(ready());
  invoke.mockResolvedValueOnce({ state: "running", job: sample().reading_job });
  await press("Check progress again");
  expect(text()).toContain("Cancel");
  expect(published()).toBeUndefined();
});

it("The reader keeps a pending choice through an unavailable poll and sees its refusal once", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  let finish!: (answer: object) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press("Keep goal");
  act(() => push({ state: "unavailable" }));
  emit(p);
  expect(button("Edit goal").disabled).toBe(true);
  await act(async () => { finish({ state: "keep-refused", reason: "Still open." }); });
  expect(text()).toContain("Still open.");
  expect(text()).not.toContain("Keep goal");
  expect(invoke).toHaveBeenCalledOnce();
});

it("The reader sees no late refusal after settling the messages during a pending Keep", async () => {
  render();
  emit(reviewPanel());
  let finish!: (answer: object) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press("Keep goal");
  emit(ready());
  await act(async () => { finish({ state: "changed" }); });
  expect(text()).not.toContain("Review the messages");
});

it("The reader cannot release Keep again between its reply and the next render", async () => {
  render();
  emit(reviewPanel());
  const keep = button("Keep goal").onPress;
  invoke.mockResolvedValueOnce({ state: "changed" });
  await act(async () => {
    keep();
    await Promise.resolve();
    await Promise.resolve();
    keep();
  });
  expect(invoke).toHaveBeenCalledOnce();
});

it.each([["consistent", "in line with"], ["departure", "away from"]])(
  "The reader sees a unanimous %s lean under Can't tell", (lean, direction) => {
    render();
    const p = sample(12);
    p.drift_view.lines = [
      { key: "goal", state: "cant-tell", lean }, { key: "part", state: "cant-tell", lean },
      { key: "claims", state: "consistent" },
    ];
    emit(panelSchema.parse(p));
    expect(text()).toContain(`Can't tell Leaning: ${direction} your goal · low confidence`);
  });

it("The reader sees no lean for missing, mixed, unknown or answered criteria", () => {
  render();
  const p = sample(12);
  const row = { key: "goal", state: "cant-tell", lean: "consistent" };
  for (const lines of [[row, { state: "cant-tell" }], [row, { ...row, lean: "departure" }],
    [{ ...row, lean: "unknown" }], [row, { ...row, state: "consistent" }], [{ ...row, key: "claims" }]]) {
    p.drift_view.lines = lines;
    emit(p);
    expect(text()).toContain("Can't tell");
    expect(text()).not.toContain("Leaning:");
  }
});

it("The reader sees So far for either scope flag and plain words without them", () => {
  render();
  const p = ready();
  const d = p.drift_view;
  delete d.so_far;
  emit(panelSchema.parse(p));
  expect(text()).toContain("So far: On track");
  delete d.pill!.so_far;
  emit(panelSchema.parse(p));
  expect(text()).toContain("On track");
  expect(text()).not.toContain("So far:");
  d.so_far = true;
  emit(panelSchema.parse(p));
  expect(text()).toContain("So far: On track");
  emit(sample(12));
  expect(text()).toContain("So far: Can't tell");
});

it("The reader sees the earlier level and cited departure only for newer work", () => {
  render();
  const p = ready();
  const d = p.drift_view;
  d.pill = null;
  d.stale = { kind: "work", before: null };
  d.departures = ["goal"];
  d.lines = [{ key: "goal", clause: "Keep the API", cites: ["fact"] }];
  p.citations = [{ fact_id: "fact", summary: "Renamed it.", number: "42", at: null }];
  emit(panelSchema.parse(p));
  expect(text()).not.toMatch(/Earlier level|So far:/);
  expect(text()).toMatch(/Out of date.*From the earlier check.*Departs from your goal · 1.*Keep the API.*Renamed it/);
  vi.setSystemTime(new Date(2026, 1, 2, 15));
  d.earlier_level = { level: "high", read_at: new Date(2026, 1, 2, 14, 56).getTime() / 1000 };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Out of date Earlier level: Off course · read 14:56");
  expect(text()).not.toMatch(/Checked at|So far:/);
  vi.setSystemTime(new Date(2026, 1, 3));
  emit(panelSchema.parse(p));
  expect(text()).toContain("Earlier level: Off course · read 2026-02-02 14:56");
  p.session.harness = "codex";
  emit(p);
  expect(text()).not.toContain("Earlier level");
  expect(text()).toContain("Renamed it.");
  p.session.harness = "claude";
  for (const kind of ["intent", "withdrawn"]) {
    d.stale.kind = kind;
    emit(p);
    expect(text()).not.toMatch(/Earlier level|Renamed it/);
  }
});

it("The reader sees the earlier level without a departure and no invented level for an unknown token", () => {
  render();
  const p = ready();
  const d = p.drift_view;
  d.stale = { kind: "work", before: null };
  d.pill = null;
  d.earlier_level = { level: "none_or_low", read_at: Date.now() / 1000 };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Earlier level: On track · read");
  expect(text()).not.toContain("From the earlier check");
  d.earlier_level.read_at = 1e20;
  emit(panelSchema.parse(p));
  expect(text()).not.toContain("Earlier level");
  d.earlier_level = { level: "unknown", read_at: Date.now() / 1000 };
  emit(panelSchema.parse(p));
  expect(text()).not.toContain("Earlier level");
});

it("The reader sees a vague goal without a provisional prefix", () => {
  render();
  const p = sample(12);
  p.drift_view.so_far = true;
  p.drift_view.analysis = { level: "not_enough", reasons: ["goal-unclear"], withheld: false };
  emit(p);
  expect(text()).toContain("Goal too vague to check");
  expect(text()).not.toContain("So far:");
});

it.each(["failed", "withheld", "record-changed"])(
  "The reader sees no lean when the check is %s", state => {
    render();
    const p = sample(12);
    p.drift_view.lines = [{ key: "goal", state: "cant-tell", lean: "consistent" }];
    p.drift_view.failed_check = state === "failed";
    p.drift_view.analysis = { level: "not_enough", withheld: state === "withheld",
      reasons: state === "record-changed" ? ["record-changed"] : [] };
    emit(p);
    expect(text()).toContain("Can't tell");
    expect(text()).not.toContain("Leaning:");
  });

it.each(["omitted", "malformed"])("The reader keeps the check time when the earlier level is %s", state => {
  render();
  const p = ready();
  p.drift_view.stale = { kind: "work", before: null };
  delete p.drift_view.earlier_level;
  if (state === "malformed") Object.assign(p.drift_view, { earlier_level: { level: "high" } });
  const parsed = panelSchema.parse(p);
  // The outer partial object masks a required field. Check the field's own wire format too.
  const earlier = panelSchema.shape.drift_view.shape.earlier_level.unwrap();
  expect(earlier.encode(parsed.drift_view.earlier_level)).toBeUndefined();
  emit(parsed);
  expect(text()).toMatch(/Out of date.*Checked at/);
  expect(text()).not.toContain("Earlier level");
});

it("The reader sees an earlier level without a revision until a failed check supersedes it", () => {
  render();
  const p = ready();
  p.revision_read = null;
  p.drift_view.stale = { kind: "work", before: null };
  p.drift_view.earlier_level = { level: "high", read_at: Date.now() / 1000 };
  emit(p);
  expect(text()).toContain("Earlier level: Off course");
  emit(p, "failed");
  expect(text()).toContain("Out of date");
  expect(text()).not.toContain("Earlier level");
});

it("The reader can review earlier evidence without a steering offer while checks are blocked", () => {
  const { session, ...follow } = states["work-stale"];
  const data = { ...follow, session: { ...session, blocked: { reason: "AI use is paused.", next: "Resume AI." } } };
  const theme = { colors: {} } as PluginWorkspacePanelProps["theme"];
  act(() => { view = create(createElement(RenderedPanel, { data, theme, compact: false })); });
  expect(text()).toContain("From the earlier check");
  expect(text()).not.toContain("Steer back");
});

it("The reader sees the stale explanation when an open message predates the check", () => {
  render();
  const p = reviewPanel();
  p.drift_view.stale = { kind: "work", before: null };
  emit(p);
  expect(text()).toMatch(/Out of date.*earlier work.*Settle your message first/);
  expect(text()).not.toMatch(/because you sent a later message|Uses AI/);
});

it("The reader sees tomorrow when the daily limit lifts across local midnight", () => {
  vi.setSystemTime(new Date(2029, 11, 31, 23, 30));
  render();
  const retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
  emit({ ...ready(), reading_reason: "daily-cap", retry_at });
  expect(text()).toContain("You can check progress again at 08:05 tomorrow.");
});

const sourceLine = "Live estimate: reads test and build results and file paths, not what your goal says.";
// DriftLevelView.tsx noEvidence()
const explanation = "Compass’s reader thought your goal looked done. It cited only the agent’s messages, so Compass couldn’t verify the result.";

function livePanel(): Panel {
  const p = ready();
  p.checked_at = null;
  p.revision_read = null;
  Object.assign(p.drift_view, { reading: false, analysis: null, pill: null, lines: [], so_far: false,
    estimate: { level: "not_enough", source: "live", reasons: ["no-passing-check"], source_line: sourceLine } });
  return p;
}

it.each([
  ["medium", "claim-contradicted", "The record contradicts what the agent said."],
  ["medium", "claim-not-shown", "The record read does not show what the agent said."],
  ["medium", "pass-then-write", "A check passed, then files were written after it."],
  ["high", "failed-check", "A check failed."],
  ["extreme", "future", "Compass did not provide a reason for this level."],
])("The reader sees why the %s level appeared for %s without an invented departure", (level, reason, words) => {
  render();
  const p = ready();
  p.drift_view.pill = { source: "analysis", level };
  p.drift_view.analysis = { level, reasons: [reason, "floor-met"], withheld: false };
  p.next_step = { sentence: "Follow the board step.", control: null };
  emit(panelSchema.parse(p));
  expect(text()).toContain(words);
  expect(text().split("Follow the board step.")).toHaveLength(2);
  expect(text()).not.toMatch(/Departs from|Steer back|Live estimate/);
  expect(button("Check progress again").disabled).toBe(false);
  p.reading_reason = "daily-cap";
  emit(p);
  expect(text()).not.toContain("Follow the board step.");
});

it("The reader sees the source and reasons of the displayed estimate only", () => {
  render();
  const p = livePanel();
  p.drift_view.pill = { source: "live", level: "high" };
  p.drift_view.estimate = { source: "live", level: "high", source_line: sourceLine, reasons: ["failed-check", "pass-then-command"] };
  p.drift_view.analysis = { level: "medium", reasons: ["claim-not-shown"], withheld: false };
  emit(panelSchema.parse(p));
  expect(text()).toContain(sourceLine);
  expect(text()).toContain("A check failed. A check passed, then a command ran after it.");
  expect(text()).not.toContain("what the agent said");
  p.drift_view.pill.source = "monitor";
  p.live_monitor = { level: { level: "high", reason: "The latest turns changed direction." } };
  p.drift_view.estimate = { source: "monitor", level: "high" };
  emit(panelSchema.parse(p));
  expect(text()).toContain("The latest turns changed direction.");
  expect(text()).not.toMatch(/reads test|A check failed/);
  p.drift_view.estimate.reasons = ["failed-check"];
  emit(panelSchema.parse(p));
  expect(text()).toContain("A check failed.");
  expect(text()).not.toContain("changed direction");
});

it("The reader can name a recorded tracker result without being told to run tests", async () => {
  render();
  const p = ready();
  p.session.annotation_goal = "Create a GitHub Project with milestones and issues";
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: true };
  p.drift_view.lines = [{ key: "goal", result: "consistent with the evidence read", cites: ["a", "b", "c"] }];
  p.citations = ["a", "b", "c"].map(fact_id => ({ fact_id, type: "agent_message" }));
  p.next_step = { kind: "name-result", control: "goal-editor", sentence: "Edit your goal to name a recorded result, such as a created issue. Compass needs recorded evidence of the outcome before it gives a level." };
  emit(panelSchema.parse({ ...p, goal_messages_only: true, explanation }));
  expect(text()).toContain("Can't tell");
  expect(text().split(explanation)).toHaveLength(2);
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).not.toMatch(/that part|test|lint|build/i);
  expect(button("Check progress again").disabled).toBe(false);
  await press("Edit goal");
  expect(text()).toContain("Save goal");
});

it("The reader sees the excerpt step and no verdict inferred from a missing flag", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: true };
  p.next_step = { kind: "edit-goal", control: "goal-editor", sentence: "Edit the goal. The saved goal is only an excerpt." };
  emit(panelSchema.parse({ ...p, explanation }));
  expect(text()).toContain("The record did not give Compass enough evidence to place the work on the scale.");
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).not.toContain(explanation);
  p.next_step = { control: "goal-editor", sentence: "Older advice." };
  emit(panelSchema.parse(p));
  expect(text()).toMatch(/verify a recorded result.*Older advice/);
});

it("The reader gets one first press when the board offers it, even if the wording changes", () => {
  render();
  const p = livePanel();
  p.next_step = { kind: "check-progress", control: null, sentence: "Read the record against your goal." };
  emit(panelSchema.parse(p));
  expect(text()).toMatch(/Not checked yet.*Read the record/);
  expect(button("Check progress").disabled).toBe(false);
  expect(text()).not.toMatch(/Too early|Checked at|Check progress again/);
  delete p.next_step.kind;
  emit(panelSchema.parse(p));
  expect(text()).toMatch(/Too early to tell.*Read the record/);
});

it.each(["wait", "restart-model-calls", "resume-ai"])("The reader sees the first check refusal for %s without a press", kind => {
  render();
  const p = livePanel();
  p.next_step = { kind, control: null, sentence: "The reader is unavailable in this build." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).not.toMatch(/Too early|Check progress|Uses AI/);
});

it.each([
  ["an idle session", "idle", "continue-session", "Ask the agent to continue in the Paseo composer."],
  ["a session waiting for input", "needs_input", "answer-session", "Review the pending input or approval request in the session and respond there."],
  ["an ended session", "ended", "review-result", "Review the result in the ended session against your goal."],
])("The reader of %s gets the board's advice without sending anything", (_description, state, kind, sentence) => {
  render();
  const p = ready();
  p.session.state = state;
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["outcome-not-reached"], withheld: true };
  p.next_step = { kind, control: null, sentence };
  emit(panelSchema.parse(p));
  // DriftLevelView.tsx absence() missed()
  expect(text()).toContain("Can't tell The last check didn’t reach your goal. Next step " + sentence);
  expect(text()).toContain("Checked at");
  expect(text()).not.toMatch(/Too early|Put in composer|Check progress again/);
  expect(invoke).not.toHaveBeenCalled();
  delete p.next_step.kind;
  emit(panelSchema.parse(p));
  // drift/sentences.ts BLOCKER_LINES
  expect(text()).toContain("Work against your intent was not reached at this stop. Next step " + sentence);
  expect(text()).not.toContain("too little work");
});

it("The reader sees the restart instruction supplied for a disabled run", () => {
  render();
  const p = livePanel();
  p.reading_reason = "run-disabled";
  p.next_step = { kind: "restart-model-calls", control: null, sentence: "Restart with model calls enabled." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).not.toMatch(/Too early|Uses AI/);
});

it("The reader sees a genuine early estimate when the board still offers a check after more work", () => {
  render();
  const p = livePanel();
  p.drift_view.estimate!.reasons = ["no-passing-check", "scan-incomplete"];
  p.next_step = { kind: "wait", control: "check-progress", sentence: "Let the session do some more work." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(sourceLine);
  expect(text()).toMatch(/Too early to tell.*Let the session/);
  expect(button("Check progress").disabled).toBe(false);
});

it("The reader sees a messages-only verdict once from the view even without the optional explanation", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.goal_messages_only = true;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: true };
  p.no_departure_cited = true;
  emit(panelSchema.parse(p));
  expect(text().split(explanation)).toHaveLength(2);
  expect(text()).not.toMatch(/that part|cited no departure/);
});

it("The reader sees the board's explanation once even when a goal row repeats the card step", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: true };
  p.drift_view.lines = [{ key: "goal", state: "cant-tell" }];
  p.goal_messages_only = true;
  p.explanation = "The reader could cite only the agent’s messages.";
  p.next_step = { kind: "name-result", control: "goal-editor", sentence: "Name a recorded result." };
  p.line_steps.goal = { control: null, sentence: p.next_step.sentence };
  emit(panelSchema.parse(p));
  expect(text().split(p.explanation)).toHaveLength(2);
  expect(text().split(p.next_step.sentence)).toHaveLength(2);
});

it("The reader settles a later message before seeing the first check offer, regardless of its words", () => {
  render();
  const p = livePanel();
  p.drift_view.unsettled = true;
  p.next_step = { kind: "check-progress", control: null, sentence: "Read the record now." };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Settle your message first");
  expect(text()).not.toMatch(/Read the record now|Uses AI/);
});

it("The reader sees only the reason for the raised monitor level", () => {
  render();
  const p = livePanel();
  p.drift_view.pill = { source: "monitor", level: "high" };
  p.drift_view.estimate = { source: "monitor", level: "high" };
  const reason = "The latest turns follow the planned queue work.";
  p.live_monitor = { level: { level: "high", floor_applied: true, reason } };
  for (const reasons of [undefined, [], ["failed-check"]]) {
    p.drift_view.estimate.reasons = reasons;
    emit(panelSchema.parse(p));
    expect(text()).toContain("Live monitor Off course");
    expect(text()).not.toContain(reason);
    expect(text()).toContain(reasons?.length ? "A check failed." : "Compass did not provide a reason for this level.");
  }
});

it("The reader gets the board’s evidence summary when editing an excerpt", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: false };
  p.citations = [{ fact_id: "c1", type: "check", result: "passed" }];
  p.drift_view.lines = [
    { key: "goal", state: "consistent", cites: ["c1"] },
    { key: "line_1", clause: "Tests pass", state: "consistent", cites: ["c1"] },
    { key: "line_2", clause: "Publish the queue migration notes", state: "cant-tell", cites: [] },
  ];
  p.next_step = { kind: "edit-goal", control: "goal-editor", sentence: "Edit the goal. The saved goal is only an excerpt." };
  emit(panelSchema.parse(p));
  expect(text()).toContain("The record did not give Compass enough evidence to place the work on the scale.");
  expect(text()).not.toContain("Your goal is not shown");
  expect(text()).toContain(p.next_step.sentence);
});

it("The reader gets recorded-result advice for both a saved line and the goal alone", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["line-not-shown-by-a-check"], withheld: false };
  p.citations = [{ fact_id: "a", type: "agent_message" }, { fact_id: "b", type: "tool" }];
  p.next_step = { kind: "name-result", control: "goal-editor", sentence: "Name a recorded result." };
  p.drift_view.lines = [{ key: "goal", state: "cant-tell", cites: ["a", "b"] }];
  emit(panelSchema.parse(p));
  expect(text()).toContain("Compass could not verify a recorded result for your goal.");
  p.drift_view.lines.push({ key: "line_1", state: "cant-tell" });
  emit(panelSchema.parse(p));
  expect(text()).toContain("The record did not give Compass enough evidence to place the work on the scale.");
  expect(text()).toContain(p.next_step.sentence);
  p.drift_view.lines.pop();
  p.line_steps = { line_1: { sentence: "Check this line.", control: null } };
  // DriftLevelView.tsx noEvidence()
  const generic = "The record did not give Compass enough evidence to place the work on the scale.";
  emit(panelSchema.parse(p));
  expect(text()).toContain(generic);
  delete p.drift_view.lines;
  p.line_steps = {};
  emit(panelSchema.parse(p));
  expect(text()).toContain(generic);
  expect(text()).not.toContain("Your goal is not shown");
});

it.each(["paused", "ready"])("The reader gets one applicable action for a changed record while %s", state => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["record-changed"], withheld: false };
  p.next_step = { control: "check-progress", sentence: "Check progress again for a reading of the work and goal as they are now." };
  if (state === "paused") p.reading_reason = "model-calls-paused";
  emit(panelSchema.parse(p));
  expect(text()).toContain("What this check read has changed since, so it shows no level.");
  const buttons = view.root.findAllByProps({ accessibilityRole: "button", accessibilityLabel: "Check progress again" });
  if (state === "paused") {
    expect(text()).toContain("Resume AI use on the Compass board.");
    expect(text()).not.toContain("Check progress again");
    expect(buttons).toHaveLength(0);
  } else {
    expect(text()).toContain(p.next_step.sentence);
    expect(text()).not.toContain("Check progress again.");
    expect(buttons).toHaveLength(1);
    expect(button("Check progress again").disabled).toBe(false);
  }
});

it("The reader sees no monitor verdict on a live estimate or mismatched source note on either level", () => {
  render();
  const p = livePanel();
  p.live_monitor = { level: { level: "high", reason: "The latest turns changed direction." } };
  p.drift_view.pill = { source: "live", level: "high" };
  p.drift_view.estimate = { source: "monitor", level: "high", source_line: sourceLine };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Live estimate Off course");
  expect(text()).not.toContain("changed direction");
  expect(text()).not.toContain(sourceLine);
  p.drift_view.pill.source = "monitor";
  p.drift_view.estimate.source = "live";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Live monitor Off course");
  expect(text()).not.toContain(sourceLine);
});

it("The reader can edit a messages-only goal while settling a message without a retry", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.unsettled = true;
  p.goal_messages_only = true;
  p.next_step = { kind: "name-result", control: "goal-editor", sentence: "Check progress again, or edit your goal to name a recorded result." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(explanation);
  expect(text()).toContain("Settle your message first.");
  expect(text()).toContain(p.next_step.sentence);
  expect(button("Edit goal").disabled).toBe(false);
  expect(text()).not.toContain("Uses AI");
  delete p.next_step.kind;
  emit(panelSchema.parse(p));
  expect(text()).not.toContain(p.next_step.sentence);
});

it("The reader gets review guidance even when a typed step mentions keeping the goal", () => {
  render();
  const p = ready();
  p.drift_view.unsettled = true;
  p.next_step = { kind: "edit-goal", control: "goal-editor", sentence: "Edit or keep the goal on the Compass board." };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Review the messages on the Compass board.");
  delete p.next_step.kind;
  emit(panelSchema.parse(p));
  expect(text()).not.toContain("Review the messages on the Compass board.");
});

it("The reader keeps the board’s blocker when the analysis has a level", () => {
  render();
  const p = ready();
  p.drift_view.analysis!.reasons = ["line-not-shown-by-a-check"];
  for (const withheld of [false, true]) {
    p.drift_view.analysis!.withheld = withheld;
    emit(p);
    // drift/level.ts goalAloneBlockers() via sentences.ts GOAL_NOT_SHOWN
    expect(text()).toContain("Your goal is not shown by any check.");
    p.drift_view.lines!.push({ key: "output" });
    emit(p);
    // drift/sentences.ts BLOCKER_LINES
    expect(text()).toContain("A line of your intent is not shown by any check.");
    p.drift_view.lines!.pop();
  }
});

it.each([
  { order: "later direction alone", reasons: ["later-direction"] },
  { order: "timing first", reasons: ["outcome-not-reached", "later-direction"] },
  { order: "later direction before timing", reasons: ["later-direction", "outcome-not-reached"] },
])(
  "The reader sees the unsettled direction even with $order", ({ reasons }) => {
    render();
    const p = sample(12);
    p.drift_view.analysis!.reasons = reasons;
    emit(p);
    // DriftLevelView.tsx withheldReason() via sentences.ts BLOCKER_LINES
    expect(text()).toContain("Can't tell");
    expect(text()).toContain("A later direction of yours is unsettled. Next step Settle your message first. You sent a later message.");
    p.drift_view.analysis!.reasons = ["outcome-not-reached"];
    emit(p);
    expect(text()).toContain("Too early to tell");
  },
);

const missingLine = "line-not-shown-by-a-check";
it.each([
  // DriftLevelView.tsx noEvidence()
  { reasons: [missingLine], sentence: "Compass could not verify a recorded result for your goal." },
  // DriftLevelView.tsx noEvidence()
  { reasons: [missingLine], failed: true, sentence: "The record did not give Compass enough evidence to place the work on the scale." },
  // DriftLevelView.tsx noEvidence() and drift/sentences.ts BLOCKER_LINES
  { reasons: [missingLine, "no-passing-check"], sentence: "The record did not give Compass enough evidence to place the work on the scale. No check has passed yet." },
  // DriftLevelView.tsx absence() and drift/sentences.ts BLOCKER_LINES
  { reasons: ["outcome-not-reached", "no-passing-check"], kind: "continue-session", sentence: "The record has too little work to check progress yet. No check has passed yet." },
  // DriftLevelView.tsx absence()
  { reasons: ["outcome-not-reached"], kind: "continue-session", failed: true, sentence: "The record has too little work to check progress yet." },
  // DriftLevelView.tsx withheldReason() via sentences.ts BLOCKER_LINES
  { reasons: [missingLine, "later-direction"], sentence: "A later direction of yours is unsettled." },
  // DriftLevelView.tsx withheldToken() via sentences.ts BLOCKER_LINES, retry comes from next_step
  { reasons: [missingLine, "later-direction", "record-changed"], sentence: "What this check read has changed since, so it shows no level." },
  // DriftLevelView.tsx absence()
  { reasons: ["outcome-not-reached"], kind: "wait", sentence: "The record has too little work to check progress yet." },
  // DriftLevelView.tsx absence() missed()
  { reasons: ["outcome-not-reached"], kind: "continue-session", sentence: "The last check didn’t reach your goal." },
  // DriftLevelView.tsx absence()
  { reasons: ["goal-unclear"], sentence: "Give the goal a specific outcome Compass can check." },
  // DriftLevelView.tsx noEvidence() and drift/sentences.ts REASON_LINES
  { reasons: ["claim-not-shown", missingLine], sentence: "The record did not give Compass enough evidence to place the work on the scale. The record read does not show what the agent said." },
  // DriftLevelView.tsx noEvidence() and drift/sentences.ts BLOCKER_LINES
  { reasons: ["scan-incomplete", missingLine], sentence: "The record did not give Compass enough evidence to place the work on the scale. The record was not read in full." },
  // DriftLevelView.tsx absence() and drift/sentences.ts BLOCKER_LINES
  { reasons: ["scan-incomplete", "outcome-not-reached", "scan-incomplete"], kind: "wait", sentence: "The record has too little work to check progress yet. The record was not read in full." },
])("The reader sees $sentence for $reasons", ({ reasons, sentence, kind, failed }) => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.failed_check = !!failed;
  p.drift_view.analysis = { level: "not_enough", reasons, withheld: true };
  p.next_step = { kind, control: null, sentence: "Board advice." };
  emit(p);
  expect(text()).toContain(sentence + " Next step Board advice.");
  expect(text()).not.toMatch(/that part of your goal|not shown by any check/);
  if (reasons.includes("later-direction")) expect(text()).not.toMatch(/verify a recorded result|enough evidence/);
  if (reasons.includes("record-changed")) expect(text()).not.toContain("unsettled.");
});

it.each([
  // DriftLevelView.tsx absence()
  ["work", "This check describes earlier work or an earlier goal."],
  // DriftLevelView.tsx absence()
  ["intent", "This check describes earlier work or an earlier goal."],
  // DriftLevelView.tsx absence() via result.ts resultStale()
  ["withdrawn", "This check was withdrawn."],
])("The reader sees the board’s explanation for a stale check (%s)", (kind, sentence) => {
  render();
  const p = ready();
  p.drift_view.stale = { kind, before: null };
  emit(p);
  expect(text()).toContain(sentence);
});

it("The reader gets the board's custom pause guidance only for the matching first check", () => {
  render();
  const p = livePanel();
  p.reading_reason = "model-calls-paused";
  p.next_step = { kind: "resume-ai", control: null, sentence: "Resume this board’s reader before checking." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).not.toContain("Uses AI");
  emit(panelSchema.parse({ ...ready(), reading_reason: p.reading_reason, next_step: p.next_step }));
  expect(text()).toContain("Resume AI use on the Compass board.");
  expect(text()).not.toContain(p.next_step.sentence);
  p.next_step.kind = "wait";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Resume AI use on the Compass board.");
  p.reading_reason = "run-disabled";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Restart Compass with checks enabled.");
});

it("The reader's first-check wait does not block a stored check or monitor level", () => {
  const p = livePanel();
  p.next_step = { kind: "wait", control: null, sentence: "Wait for the record." };
  expect(retryBlocked(p)).toBe(true);
  p.drift_view.reading = true;
  expect(retryBlocked(p)).toBe(false);
  p.drift_view.reading = false;
  p.drift_view.pill = { source: "monitor", level: "high" };
  expect(retryBlocked(p)).toBe(false);
});

const direction = "Open the Compass board on the computer running this session.";

function plainBoardHelp(words: string) {
  expect(text().split(words)).toHaveLength(2);
  expect(view.root.findAll(node => String(node.type) === "a" || node.props.accessibilityRole === "link" ||
    node.props.href || (node.props.accessibilityRole === "button" && /board|127\.0\.0\.1/i.test(node.props.accessibilityLabel)))).toHaveLength(0);
  const label = view.root.find(node => String(node.type) === "Text" && node.props.children === words);
  for (let node: typeof label | null = label; node; node = node.parent) {
    expect(node.props.onPress).toBeUndefined();
  }
  expect(openExternalUrl).not.toHaveBeenCalled();
}

it.each(["not-found", "ambiguous", "forbidden", "invalid-request", "unknown"])(
  "The reader learns where to check the board after %s", state => {
    render(true);
    act(() => push({ state }));
    plainBoardHelp(direction);
    expect(text()).not.toContain("127.0.0.1");
  });

it("The reader gets installation help without directions to an absent board", async () => {
  render();
  act(() => push({ state: "no-board" }));
  expect(text()).not.toContain(direction);
  await press("Compass isn't installed");
  expect(text()).toContain("Follow the setup guide");
  expect(text()).not.toContain(direction);
});

it.each([
  { kind: "resume-ai", control: null, sentence: "Resume AI use." },
  { control: "prompt-size", sentence: "Lower the limit." },
  { control: null, sentence: "Raise the Prompt size limit in Settings on the board." },
  { control: null, sentence: "Open the session on the Compass board and use Show more." },
  { control: null, sentence: "Use Show more to load the cited entry." },
  { control: null, sentence: "Go to the Compass board to review access." },
  { control: null, sentence: "To load the cited entry, use Show more." },
  { control: null, sentence: "Lower the Prompt size limit in Settings." },
  { control: "show-more", sentence: "Load the cited entry." },
  { control: "check-progress", sentence: "Compare the current goal on the board." },
  { control: "add-line", sentence: "Add an outcome line." },
  { control: "goal-editor", sentence: "Edit or keep the goal on the Compass board." },
])("The reader learns where to act on “$sentence”", step => {
  render();
  emit({ ...ready(), next_step: step });
  expect(text()).toContain(step.sentence);
  plainBoardHelp(direction);
});

it("The reader sees limit advice for an empty goal only after the job ends", () => {
  render();
  const step = { control: "prompt-size", sentence: "Adjust the limit." };
  const p = { ...sample(2), draft: null, next_step: step };
  emit({ ...p, reading_job: sample().reading_job });
  expect(text()).not.toContain(step.sentence);
  expect(text()).not.toContain(direction);

  emit(p);
  expect(text()).toContain(step.sentence);
  plainBoardHelp(direction);
});

it("The reader sees limit advice again once the reading matches the revised goal", () => {
  render();
  const p = ready();
  p.next_step = { control: "prompt-size", sentence: "Adjust the limit." };
  p.session.annotation_revision = 2;
  emit(p);
  expect(text()).not.toContain(p.next_step.sentence);
  expect(text()).not.toContain(direction);

  emit({ ...p, revision_read: p.session.annotation_revision });
  expect(text()).toContain(p.next_step.sentence);
  plainBoardHelp(direction);
});

it("The reader sees the board location for an empty goal, route, policy and eligibility refusal", () => {
  render();
  emit({ ...sample(2), draft: null, next_step: { control: "prompt-size", sentence: "Adjust the limit." } });
  plainBoardHelp(direction);
  const p = ready();
  emit({ ...p, reading_route: null });
  plainBoardHelp(direction);
  emit({ ...p, reading_reason: "model-calls-paused" });
  plainBoardHelp(direction);
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: "Check the session." };
  emit(p);
  plainBoardHelp(direction);
});

it("The reader sees one board location across outcome lines and a server step that already gives it", () => {
  render();
  const p = ready();
  p.next_step = null;
  p.drift_view.lines = ["goal", "output"].map(key => ({ key, state: "cant-tell" }));
  p.line_steps.goal = { control: null, sentence: "On the Compass board, reword the line." };
  p.line_steps.output = { control: null, sentence: "Use Show more on the Compass board." };
  emit(p);
  plainBoardHelp(direction);
  p.next_step = { control: "prompt-size", sentence: direction };
  emit(p);
  plainBoardHelp(direction);
  emit({ ...p, reading_reason: "daily-cap" });
  expect(text()).not.toContain(direction);
});

it("The reader's own board words never trigger help and a Keep refusal gets one direction even during a pause", async () => {
  render();
  const p = reviewPanel();
  p.keep_goal!.messages[0].text = "Use Show more on the Compass board.";
  emit(p);
  expect(text()).not.toContain(direction);
  const reason = "Review the messages on the Compass board.";
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason });
  await press("Keep goal");
  plainBoardHelp(direction);
  expect(text().split(reason)).toHaveLength(2);
  emit({ ...p, reading_reason: "model-calls-paused" });
  plainBoardHelp(direction);
});

it.each([1, 65535, 8102, undefined, 0, -1, 65536, 2.5, "8102", NaN, Infinity])(
  "The reader sees a plain address only for a valid board port (%s)", async port => {
    render();
    act(() => push({ state: "panel", port, binding, panel: ready() }));
    await press("Show technical details");
    if (port === 1 || port === 65535 || port === 8102) {
      expect(text()).toContain("Port " + port);
      plainBoardHelp("http://127.0.0.1:" + port);
    } else {
      expect(text()).not.toContain("http://");
      expect(text()).toContain("Port unavailable");
    }
  });

it("The reader gets the server's message review instruction once when Keep is unavailable", () => {
  render();
  const p = reviewPanel();
  delete p.keep_goal;
  const sentence = "Review the messages on the Compass board.";
  p.next_step = { control: null, sentence };
  emit(p);
  expect(text().split(sentence)).toHaveLength(2);
  plainBoardHelp(direction);
});

it("The reader gets one direction for a Keep error alone and no extra review sentence", async () => {
  render();
  const p = reviewPanel(13);
  emit(p);
  const reason = "Review the messages on the Compass board.";
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason });
  await press("Keep goal");
  expect(text().split(reason)).toHaveLength(2);
  plainBoardHelp(direction);
});

it("The reader sees only visible board steps when a check is running or a line is hidden", () => {
  render();
  emit({ ...sample(), reading_reason: "model-calls-paused" });
  expect(text()).not.toContain(direction);
  const p = reviewPanel();
  p.line_steps.goal = { control: null, sentence: "Use Show more on the Compass board." };
  emit(p);
  expect(text()).not.toContain(direction);
});

it("The reader sees a Keep refusal that repeats the board step only once", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  const reason = p.next_step!.sentence;
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason });
  await press("Keep goal");
  expect(text().split(reason)).toHaveLength(2);
  plainBoardHelp(direction);
  emit({ ...p, reading_reason: "daily-cap" });
  expect(text().split(boardKeepReview)).toHaveLength(2);
  expect(text()).not.toContain("Then check progress again.");
  plainBoardHelp(direction);
});

it("The reader gets no board direction for a request to show more work in the composer", () => {
  render();
  emit({ ...ready(), next_step: { control: null, sentence: "Ask the agent to show more work." } });
  expect(text()).not.toContain(direction);
});

it.each([true, false])("The reader follows the composer instruction after a paused failure (eligibility sentence %s)", published => {
  render();
  const p = sample(14);
  p.next_step = { kind: "continue-session", control: null, sentence: "Ask the agent to continue in the Paseo composer." };
  if (published) p.session.reading_eligibility!.sentence = p.next_step.sentence;
  else p.session.reading_eligibility = { ok: true, reason: null, until: null, sentence: null };
  emit(p, "failed");
  expect(text()).toContain("Next step " + p.next_step.sentence);
  expect(text()).not.toContain(direction);
});

it.each([
  { control: null, sentence: "Show more work in the Paseo composer." },
  { control: null, sentence: "The Compass board is unavailable." },
  { control: null, sentence: "The Compass board is unavailable. Ask the agent to continue in the Paseo composer." },
  { kind: "continue-session", control: "show-more", sentence: "Ask the agent to continue in the Paseo composer." },
  { kind: "continue-session", control: null, sentence: "Use Show more to load the cited entry." },
])("The reader gets no board direction for “$sentence”", step => {
  render();
  emit({ ...ready(), next_step: step });
  expect(text()).toContain(step.sentence);
  expect(text()).not.toContain(direction);
});

it.each(["stopped", "stale", "paused"])("The reader sees the location in a %s failure reason only once", state => {
  render();
  const p = state === "paused" ? sample(14) : ready();
  if (state === "stale") p.drift_view.stale = { kind: "work", before: null };
  p.session.annotation_reading_withheld = "A check could not start. " + direction;
  if (state !== "paused") p.next_step = { control: "prompt-size", sentence: "Lower the Prompt size limit in Settings." };
  emit(p, "failed");
  expect(text()).toContain(p.session.annotation_reading_withheld);
  expect(text()).toContain(state === "paused" ? "Resume AI" : "Lower the Prompt size");
  expect(text().split(direction)).toHaveLength(2);
});

it("The reader gets a location for a bare review and keeps review alongside a typed edit", () => {
  render();
  const p = reviewPanel();
  delete p.keep_goal;
  p.next_step = null;
  emit(p);
  const review = "Review the messages on the Compass board.";
  expect(text().split(review)).toHaveLength(2);
  plainBoardHelp(direction);
  p.next_step = { kind: "edit-goal", control: "add-line", sentence: "Edit or keep the goal on the Compass board." };
  emit(p);
  expect(text().split(review)).toHaveLength(2);
  p.next_step = { kind: "add-line", control: null, sentence: "Add a line or keep the goal on the Compass board." };
  emit(p);
  expect(text().split(review)).toHaveLength(2);
});

it("The reader sees the short review in a blocked refusal without the longer step", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  const review = "Review the messages on the Compass board.";
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The list changed. " + review });
  await press("Keep goal");
  emit({ ...p, reading_reason: "daily-cap" });
  expect(text().split(review)).toHaveLength(2);
  expect(text()).not.toContain(p.next_step!.sentence);
  plainBoardHelp(direction);
});

it("The reader sees one review and one location when a Keep refusal includes the location", async () => {
  render();
  const p = reviewPanel(13);
  emit(p);
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The list changed. " + direction });
  await press("Keep goal");
  expect(text().split("Review the messages on the Compass board.")).toHaveLength(2);
  expect(text().split(direction)).toHaveLength(2);
});

it.each(["refusal", "review"])("The reader sees the location once in a blocked Keep %s", async source => {
  render();
  const p = reviewPanel();
  if (source === "review") p.next_step!.sentence += " " + direction;
  emit(p);
  const reason = source === "refusal" ? "The list changed. " + direction : "The list changed.";
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason });
  await press("Keep goal");
  emit({ ...p, reading_reason: "daily-cap" });
  expect(text()).toContain(reason);
  expect(text()).toContain(boardKeepReview);
  expect(text()).not.toContain("Then check progress again.");
  expect(text().split(direction)).toHaveLength(2);
});

it("The reader gets no extra location from a wait, an eligibility reason or a pause instruction", () => {
  render();
  const p = ready();
  p.session.reading_eligibility = { ok: false, reason: "settling", sentence: "Wait a few seconds.", until: null };
  emit(p);
  expect(text()).not.toContain(direction);
  p.session.reading_eligibility = { ok: false, reason: null, sentence: "Review this session. " + direction, until: null };
  emit(p);
  expect(text().split(direction)).toHaveLength(2);
  emit({ ...ready(), reading_reason: "model-calls-paused", next_step: { control: "resume-ai", sentence: "Resume AI use. " + direction } });
  expect(text().split(direction)).toHaveLength(2);
});

it("The reader gets no extra location for a neutral line or one with its own direction", () => {
  render();
  const p = ready();
  p.next_step = null;
  p.drift_view.lines = [{ key: "goal", state: "cant-tell" }];
  p.line_steps.goal = { control: null, sentence: "Run a test." };
  emit(p);
  expect(text()).not.toContain(direction);
  p.line_steps.goal = { control: null, sentence: "Use Show more. " + direction };
  emit(p);
  expect(text().split(direction)).toHaveLength(2);
});

it("The reader gets no extra location for a first goal with local or complete advice", () => {
  render();
  emit({ ...sample(2), draft: null, next_step: { control: null, sentence: "Edit your goal." } });
  expect(text()).not.toContain(direction);
  emit({ ...sample(2), draft: null, next_step: { control: "prompt-size", sentence: "Adjust the limit. " + direction } });
  expect(text().split(direction)).toHaveLength(2);
});

it.each([
  { choice: "docker", setup: "no-board", next: "Open the board.", count: 0 },
  { next: "Review access. " + direction, count: 1 },
] as const)("The reader sees $count board directions in Setup for “$next”", ({ count, ...problem }) => {
  const data = { title: "Alpha", provider: "claude", problem: { reason: "Check the session.", destination: "board", ...problem } } as const;
  const theme = { colors: {} } as PluginWorkspacePanelProps["theme"];
  act(() => { view = create(createElement(RenderedPanel, { data, theme, compact: false })); });
  expect(text().split(direction).length - 1).toBe(count);
});

// Compass frontend/src/drift/result.ts verdictLine (plain) and entryPhrase,
// called by ReadingResult. frontend/src/observed/values.ts clock uses local time.
describe("board departure sentence", () => {
  function reading(...rows: string[][]) {
    const p = ready();
    const at = new Date(2026, 1, 2, 9, 49).getTime() / 1000;
    p.checked_at = at + 900;
    const d = p.drift_view;
    d.reading = true;
    d.so_far = false;
    d.pill = { source: "analysis", level: "medium" };
    d.analysis = { level: "medium", reasons: ["departure"], withheld: false };
    d.lines = rows.map((cites, i) => ({ key: String(i), clause: "Keep the API", detail: "Renamed a method.", cites }));
    d.departures = d.lines.map(line => line.key!);
    p.citations = [
      { fact_id: "a", type: "agent_message", at: at + 300 },
      { fact_id: "u", type: "user_message", at },
      { fact_id: "w", subject: "write", at: at + 600 },
    ];
    return p;
  }

  it("The reader sees one departure with both messages in citation order", () => {
    render();
    const p = reading(["missing", "u", "a"]);
    p.drift_view.lines!.push({ key: "claims", cites: ["w"] });
    emit(p);
    expect(text()).toContain("Slightly off course Compass found 1 departure, at your message at 09:49 and the agent's message at 09:54.");
  });

  it("The reader sees a provisional level without qualifying a completed reading", () => {
    render();
    const p = reading(["u", "a"]);
    p.session.state = "working";
    p.drift_view.pill!.so_far = true;
    emit(p);
    expect(text()).toContain("So far: Slightly off course Compass found 1 departure, at your message at 09:49 and the agent's message at 09:54.");
  });

  it.each([0, -1])("The reader sees no message time for timestamp %i", at => {
    render();
    const p = reading(["a"]);
    p.citations[0].at = at;
    emit(p);
    expect(text()).toContain("Compass found 1 departure, at the agent's message.");
  });

  it.each([
    ["check", "failed", "a failed test or build"],
    ["check", "", "a recorded test or build"],
    ["pr", "", "a pull request created"],
    ["skill", "", "a skill used"],
    ["ci_command", "FAILED", "a failed ci check"],
    ["ci_command", "", "a recorded ci check"],
    ["command", "passed", "a command that exited 0"],
    ["command", "failed", "a command that exited non-zero"],
    ["command", "", "a command, status not recorded"],
    ["other", "", "an entry"],
  ])("The reader sees the board label for %s %s", (subject, result, label) => {
    render();
    const p = reading(["w"]);
    p.citations[2] = { fact_id: "w", type: "tool_report", subject, result, at: p.citations[2].at };
    emit(p);
    expect(text()).toContain(`Compass found 1 departure, at ${label} at 09:59.`);
  });

  it("The reader sees one departure for a repeated key and no count for an empty key", () => {
    render();
    const p = reading(["a"]);
    p.drift_view.departures = ["0", "", "0"];
    emit(p);
    expect(text()).toContain("Compass found 1 departure, at the agent's message at 09:54.");
  });

  it("The reader still sees a failed check alongside the departure", () => {
    render();
    const p = reading(["a"]);
    p.drift_view.analysis!.reasons.push("failed-check");
    emit(p);
    expect(text()).toContain("Compass found 1 departure, at the agent's message at 09:54. A check failed.");
  });

  it("The reader sees the live estimate's reason without a reading summary", () => {
    render();
    const p = reading(["a"]);
    const d = p.drift_view;
    d.reading = false;
    d.analysis = null;
    d.pill = { source: "live", level: "medium" };
    d.estimate = { source: "live", level: "medium", reasons: ["failed-check"] };
    emit(p);
    expect(text()).toContain("A check failed.");
    expect(text()).not.toContain("Compass found");
  });

  it("The reader sees the detail immediately after the departure sentence", () => {
    render();
    emit(reading(["missing"]));
    expect(text()).toContain("Compass found 1 departure. Renamed a method.");
  });

  it("The reader sees both departures at the same message only once", () => {
    render();
    emit(reading(["a"], ["a"]));
    expect(text()).toContain("Compass found 2 departures, both at the agent's message at 09:54.");
  });

  it("The reader sees only the recorded message time when the other is missing", () => {
    render();
    const p = reading(["missing", "u", "a"]);
    p.citations[0].at = null;
    emit(p);
    expect(text()).toContain("Compass found 1 departure, at your message at 09:49 and the agent's message.");
  });

  it("The reader sees a time span only for fully timed sets of more than two entries", () => {
    render();
    const p = reading(["a", "w"], ["u", "a"]);
    p.drift_view.so_far = true;
    emit(p);
    expect(text()).toContain("So far, Compass found 2 departures, citing 3 entries from 09:49 to 09:59.");
    for (const at of [0, null]) {
      p.citations[1].at = at;
      emit(p);
      expect(text()).toContain("So far, Compass found 2 departures, citing 3 entries.");
    }
  });

  it("The reader sees no claim that both departures cite the only available entry", () => {
    render();
    emit(reading(["w"], ["missing"]));
    expect(text()).toContain("Compass found 2 departures, at a file write at 09:59.");
  });

  it("The reader sees all three departures even without a level reason", () => {
    render();
    const p = reading(["u"], ["u"], ["u"]);
    p.drift_view.analysis!.reasons = [];
    emit(p);
    expect(text()).toContain("Compass found 3 departures, all at your message at 09:49.");
  });

  it("The reader never sees a helper start time presented as its finish", () => {
    render();
    const p = reading(["w"]);
    p.citations[2].subject = "helper";
    emit(p);
    expect(text()).toContain("Compass found 1 departure, at a helper finishing.");
  });

  it("The reader gets no invented count when the reason alone is published", () => {
    render();
    emit(reading());
    expect(text()).toContain("Compass found a departure.");
  });
});

const boardEdit = "Edit or keep the goal on the Compass board.";
const recovery = "Check the session on the Compass board.";

it("The reader sees both saved labels, one shared instruction and the level note", () => {
  render();
  const p = ready();
  const instruction = "Edit your goal to name a recorded result, such as a created issue.";
  const note = "Compass needs recorded evidence of the outcome before it gives a level.";
  p.next_step = { kind: "add-line", control: "add-line", sentence: instruction + " " + note };
  p.drift_view.lines = ["Invoices", "Receipts", "Totals"].map((clause, i) => {
    const key = "line_" + (i + 1);
    p.line_steps[key] = { control: null, sentence: i === 2 ? "Verify the sum." : instruction };
    return { key, clause, state: "cant-tell" };
  });
  emit(p);
  for (const words of [instruction, note, "Invoices", "Receipts", "Totals", "Verify the sum.", direction]) {
    expect(text().split(words)).toHaveLength(2);
  }
});

it("The reader gets one location across two different instructions", () => {
  render();
  const p = ready();
  p.next_step = { control: "prompt-size", sentence: "Raise the limit. " + direction };
  p.drift_view.lines = [{ key: "goal", state: "cant-tell" }];
  p.line_steps.goal = { control: null, sentence: direction + " Use Show more." };
  emit(p);
  for (const words of ["Raise the limit.", "Use Show more.", direction]) expect(text().split(words)).toHaveLength(2);
});

it("The reader sees the shared part of a Keep refusal once even during a pause", async () => {
  render();
  const p = reviewPanel();
  p.next_step!.sentence = "The list changed. " + boardEdit + " " + direction;
  emit(p);
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: boardEdit + " " + direction });
  await press("Keep goal");
  for (const paused of [false, true]) {
    if (paused) emit({ ...p, reading_reason: "model-calls-paused" });
    for (const words of ["The list changed.", boardEdit, direction]) expect(text().split(words)).toHaveLength(2);
  }
});

it.each(["settled", "Keep"])("The reader gets one location for a typed board edit with %s and none for local Edit", state => {
  render();
  const p = state === "Keep" ? reviewPanel() : ready();
  p.next_step = { kind: "edit-goal", control: "goal-editor", sentence: boardEdit };
  emit(p);
  if (state === "Keep") expect(text()).toContain("Keep goal");
  expect(text().split(boardEdit)).toHaveLength(2);
  plainBoardHelp(direction);
  p.next_step.sentence = "Edit your goal.";
  emit(p);
  expect(text()).not.toContain(direction);
});

it("The reader keeps identical messages that sound like board instructions", () => {
  render();
  const p = reviewPanel();
  for (const message of p.keep_goal!.messages) message.text = boardEdit;
  emit(p);
  expect(text().split(boardEdit)).toHaveLength(p.keep_goal!.messages.length + 1);
  expect(text()).not.toContain(direction);
});

it("The reader learns where to recover from a failed check without a step", () => {
  render();
  const p = ready();
  p.next_step = null;
  p.session.annotation_reading_withheld = recovery;
  emit(p, "failed");
  plainBoardHelp(direction);
});

it("The reader learns where to recover after a refused save", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText("Revised"));
  invoke.mockResolvedValueOnce({ state: "save-refused", reason: recovery });
  await press("Save goal");
  expect(text()).toContain(recovery);
  plainBoardHelp(direction);
});

it.each([
  recovery,
  "Goal unavailable. Check access on the Compass board.",
  "Go to the Compass board.",
  "Review the messages on the Compass board.",
  "Use Show more on the Compass board.",
])("The reader learns where to recover from unreadable setup for “%s”", advice => {
  render();
  emit({ ...ready(), annotate_unreadable: advice });
  expect(text()).toContain(advice);
  plainBoardHelp(direction);
});

it("The reader keeps the labeled pause instruction when the failure repeats it", () => {
  render();
  const p = sample(14);
  const pause = "Resume AI use on the Compass board.";
  p.session.annotation_reading_withheld = "Check failed. " + pause + " " + direction;
  p.next_step = { control: "resume-ai", sentence: pause + " " + direction };
  emit(p, "failed");
  expect(text()).toContain("Next step " + pause);
  for (const words of ["Check failed.", pause, direction]) expect(text().split(words)).toHaveLength(2);
});

it("The reader keeps a line label even when the entire step is shared", () => {
  render();
  const p = ready();
  p.next_step = { control: null, sentence: recovery };
  p.drift_view.lines = [{ key: "line_1", clause: "Invoice total", state: "cant-tell" }];
  p.line_steps.line_1 = p.next_step;
  emit(p);
  for (const words of ["Invoice total", recovery, direction]) expect(text().split(words)).toHaveLength(2);
  expect(textRows()).not.toContain("");
});

it("The reader sees one location across setup advice and its recovery step", () => {
  const problem = { reason: "Access changed. " + direction + " " + direction, next: recovery + " " + direction };
  const data = { title: "Alpha", provider: "claude", problem };
  const theme = { colors: {} } as PluginWorkspacePanelProps["theme"];
  act(() => { view = create(createElement(RenderedPanel, { data, theme, compact: false })); });
  for (const words of ["Access changed.", recovery, direction]) expect(text().split(words)).toHaveLength(2);
});

it("The reader gets one location when eligibility and the next step both give it", () => {
  render();
  const p = ready();
  p.session.reading_eligibility = { ok: false, reason: null, sentence: "Session changed. " + recovery, until: null };
  emit(p);
  for (const words of ["Session changed.", "Next step " + recovery, recovery, direction]) expect(text().split(words)).toHaveLength(2);
});

it("The reader gets the location for a typed board edit before saving a first goal", () => {
  render();
  emit({ ...sample(2), draft: null, next_step: { kind: "edit-goal", control: "goal-editor", sentence: boardEdit } });
  plainBoardHelp(direction);
});

it("The reader gets one location when the setup instruction starts with the board", () => {
  render();
  emit({ ...ready(), annotate_unreadable: "On the Compass board, check access." });
  plainBoardHelp(direction);
});

it("The reader sees no empty next step when the failure already gives the instruction", () => {
  render();
  const p = ready();
  p.next_step = { control: null, sentence: recovery };
  p.session.annotation_reading_withheld = recovery;
  emit(p, "failed");
  expect(text()).not.toContain("Next step");
  expect(text().split(recovery)).toHaveLength(2);
  plainBoardHelp(direction);
});

const reviewMessages = "Review the messages on the Compass board.";
const resumeAI = "Resume AI use on the Compass board.";

// Check the actual rows before text() normalizes whitespace and joins them.
function textRows() {
  return view.root.findAll(node => String(node.type) === "Text").map(node => [node.props.children].flat().join(""));
}

it("The reader sees the prerequisite before the recheck when Keep repeats part of the step", async () => {
  render();
  const p = reviewPanel();
  const recheck = "Then check progress again.";
  p.next_step!.sentence = boardEdit + " " + recheck;
  emit(p);
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The list changed. " + boardEdit });
  await press("Keep goal");
  const seen = text();
  for (const words of ["The list changed.", boardEdit, recheck, direction]) expect(seen.split(words)).toHaveLength(2);
  expect(seen.indexOf(boardEdit)).toBeLessThan(seen.indexOf(recheck));
});

it.each(["failure", "pause", "review"])(
  "The reader sees one unpadded review and no blank row when the %s covers the Keep refusal", async source => {
    render();
    const p = reviewPanel();
    p.next_step = null;
    emit(p);
    const reason = source === "pause" ? resumeAI : source === "review" ? reviewMessages : boardEdit;
    invoke.mockResolvedValueOnce({ state: "keep-refused", reason });
    await press("Keep goal");
    if (source === "pause") emit({ ...p, reading_reason: "model-calls-paused" });
    else {
      p.session.annotation_reading_withheld = reason;
      emit(p, "failed");
    }
    expect(text().split(reason)).toHaveLength(2);
    expect(text().split(reviewMessages)).toHaveLength(2);
    const rows = textRows();
    expect(rows).toContain(reviewMessages);
    expect(rows).not.toContain("");
  });

it.each(["opening sentence", "whole offer"])(
  "The reader sees the Keep offer once without a blank row when Edit shares its %s", overlap => {
    render();
    const p = reviewPanel();
    const opening = "You sent a later message.";
    const sentence = overlap === "whole offer" ? p.keep_goal!.sentence : opening + " Edit your goal.";
    p.next_step = { control: "goal-editor", kind: "edit-goal", sentence };
    emit(p);
    expect(text().split(opening)).toHaveLength(2);
    expect(text()).toContain(p.keep_goal!.sentence.slice(opening.length).trim());
    expect(textRows()).not.toContain("");
    expect(button("Keep goal").disabled).toBe(false);
  });

it("The reader sees the fallback review once when Edit already asks for it", () => {
  render();
  const p = reviewPanel();
  delete p.keep_goal;
  p.next_step = { control: "goal-editor", kind: "edit-goal", sentence: "Edit your goal. " + reviewMessages };
  emit(p);
  expect(text().split(reviewMessages)).toHaveLength(2);
  plainBoardHelp(direction);
});

it("The reader can still edit locally when the failure already says to edit the goal", () => {
  render();
  const p = ready();
  const sentence = "Edit your goal.";
  p.next_step = { control: "goal-editor", kind: "edit-goal", sentence };
  p.session.annotation_reading_withheld = sentence;
  emit(p, "failed");
  expect(text().split(sentence)).toHaveLength(2);
  expect(button("Edit goal").disabled).toBe(false);
  expect(text()).not.toContain(direction);
});

it("The reader sees one next step when the pause covers all the Keep advice", async () => {
  render();
  const p = reviewPanel();
  p.next_step = { control: "goal-editor", sentence: reviewMessages };
  emit(p);
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: reviewMessages });
  await press("Keep goal");
  const sentence = resumeAI + " " + reviewMessages;
  emit({ ...p, reading_reason: "model-calls-paused", next_step: { control: "resume-ai", sentence } });
  expect(text()).toContain("Next step " + sentence);
  expect(text().split("Next step")).toHaveLength(2);
});

it("The reader sees no board direction when only the draft asks for the board after a refused save", async () => {
  render();
  emit(ready());
  await press("Edit goal");
  act(() => view.root.findByProps({ multiline: true }).props.onChangeText(recovery));
  const reason = "Keep a copy of your goal outside Compass.";
  invoke.mockResolvedValueOnce({ state: "save-refused", reason });
  await press("Save goal");
  expect(text()).toContain(reason);
  expect(text()).not.toContain(direction);
});

it("The reader sees no direction for a quoted action in a setup description", () => {
  render();
  const description = "The action “Open the Compass board” is unavailable.";
  emit({ ...ready(), annotate_unreadable: description });
  expect(text()).toContain(description);
  expect(text()).not.toContain(direction);
});

it("The reader gets a location for a board-only line control without a card step", () => {
  render();
  const p = ready();
  p.next_step = null;
  p.drift_view.lines = [{ key: "line_1", state: "cant-tell", clause: "Totals" }];
  p.line_steps.line_1 = { control: "prompt-size", sentence: "Raise the limit." };
  emit(p);
  expect(text()).toContain("Totals Raise the limit.");
  plainBoardHelp(direction);
});

it("The reader sees no empty reason when the labeled next step already explains the pause", () => {
  render();
  const sentence = "AI use is paused. " + resumeAI;
  emit({ ...ready(), reading_reason: "model-calls-paused", next_step: { control: "resume-ai", sentence } });
  expect(text()).toContain("Next step " + sentence);
  expect(textRows()).not.toContain("");
});

it("The reader sees the board's paragraph break between instructions", () => {
  render();
  const sentence = "First do this.\n\nThen do that.";
  emit({ ...ready(), next_step: { control: null, sentence } });
  expect(textRows()).toContain(sentence);
});

it("The reader sees the complete example in two distinct instructions that use e.g.", () => {
  render();
  const p = ready();
  const first = "Name a result, e.g. a created issue.";
  const second = "Name a test, e.g. a created issue.";
  p.next_step = { control: null, sentence: first };
  p.drift_view.lines = [{ key: "line_1", clause: "Totals", state: "cant-tell" }];
  p.line_steps.line_1 = { control: null, sentence: second };
  emit(p);
  expect(textRows()).toContain(first);
  expect(textRows()).toContain(second);
});

it.each([false, true])("The reader sees a first refusal without a next step or board pointer (high monitor %s)", monitor => {
  render();
  const p = livePanel();
  if (monitor) p.drift_view.pill = { source: "monitor", level: "high" };
  const sentence = "Reading availability has not been read, so no reading can be offered. Compass asks again with the next update.";
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence };
  p.next_step = { kind: "wait", control: null, sentence };
  emit(panelSchema.parse(p));
  expect(textRows().filter(row => row === sentence)).toHaveLength(1);
  expect(text()).not.toMatch(/Next step|Compass board|Check progress|Uses AI/);
  if (monitor) expect(text()).toContain("Live monitor Off course");
  expect(invoke).not.toHaveBeenCalled();
});

it.each([false, true])("The reader sees the store refusal (corrected route %s)", corrected => {
  render();
  const p = livePanel();
  const store = "Restore access to the Compass store before checking progress.";
  p.reading_reason = "store-unavailable";
  p.next_step = { kind: "wait", control: null, sentence: store };
  if (corrected) p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: store };
  emit(panelSchema.parse(p));
  expect(text().split(store)).toHaveLength(2);
  expect(text()).not.toMatch(/daily checks left|saved settings|Check progress|Uses AI/);
});

it.each([[false, false], [false, true], [true, false], [true, true]])(
  "The reader sees both pause and settling guidance (corrected route %s, high monitor %s)", (corrected, high) => {
    render();
    const p = livePanel();
    if (high) p.drift_view.pill = { source: "monitor", level: "high" };
    const wait = "Ready in a few seconds.";
    const resume = "Resume AI use on the Compass board.";
    p.reading_reason = "model-calls-paused";
    const held = "Still settling.";
    p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: held };
    p.next_step = corrected ? { kind: "resume-ai", control: null, sentence: resume } :
      { kind: "wait", control: null, sentence: wait };
    emit(panelSchema.parse(p));
    expect(text()).not.toContain(corrected ? wait : held);
    for (const words of [corrected ? held : wait, resume]) expect(text().split(words)).toHaveLength(2);
    expect(text()).not.toMatch(/Check progress|Uses AI/);
  });

it("The reader can distinguish a quiet parent waiting on a helper from a working session", () => {
  render();
  const p = ready();
  p.session.state = "working";
  p.session.state_detail = "waiting on a linked child session";
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["outcome-not-reached"], withheld: true };
  const resume = "Ask the agent to continue in the Paseo composer.";
  const wait = "Let the session do some more work, then check progress again.";
  p.next_step = { kind: "continue-session", control: null, sentence: resume };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("Quiet · Helper working");
  expect(text()).toContain(resume);
  expect(text()).not.toContain(wait);
  p.session.state = "idle";
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("Quiet");
  p.session.state = "working";
  p.session.state_detail = null;
  p.next_step = { kind: "wait", control: "check-progress", sentence: wait };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("Working");
  expect(text()).toContain(wait);
  expect(text()).not.toContain(resume);
});

it("The reader sees a local quote time only for a positive timestamp", () => {
  render();
  const p = ready();
  p.drift_view.departures = ["goal"];
  p.drift_view.lines = [{ key: "goal", clause: "Keep the API", cites: ["fact"] }];
  for (const at of [new Date(2026, 1, 2, 14, 56).getTime() / 1000, 0, -1]) {
    p.citations = [{ fact_id: "fact", summary: "Renamed it.", number: "42", at }];
    emit(panelSchema.parse(p));
    expect(textRows()).toContain(at > 0 ? "#42 · 14:56" : "#42 · Time unavailable");
  }
});

it("The reader sees the current withheld summary and distinct detail once each", () => {
  render();
  const p = sample(14);
  const summary = "The latest progress check did not produce a reading.";
  emit(panelSchema.parse(p));
  for (const words of [summary, p.session.annotation_reading_withheld!]) expect(text().split(words)).toHaveLength(2);
  // Without a policy card there is no second deduplication pass.
  p.reading_reason = null;
  p.next_step = null;
  p.session.annotation_reading_withheld = summary;
  emit(panelSchema.parse(p));
  expect(text().split(summary)).toHaveLength(2);
});

it("The reader sees generic evidence only for the published excerpt Edit step unless a blocker wins", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: [], withheld: false };
  const evidence = "The record did not give Compass enough evidence to place the work on the scale.";
  p.next_step = { kind: "edit-goal", control: "goal-editor",
    sentence: "Edit the goal to say what done looks like, then check progress again. The saved goal is only an excerpt of the first prompt." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(evidence);
  expect(text()).toContain(p.next_step.sentence);
  p.drift_view.analysis.reasons = ["later-direction"];
  emit(panelSchema.parse(p));
  expect(text()).toContain("A later direction of yours is unsettled.");
  expect(text()).not.toContain(evidence);
  p.drift_view.analysis.reasons = [];
  delete p.next_step.kind;
  emit(panelSchema.parse(p));
  expect(text()).not.toContain(evidence);
  p.next_step.kind = "edit-goal";
  p.next_step.sentence = "Edit the goal to clarify the result.";
  emit(panelSchema.parse(p));
  expect(text()).not.toContain(evidence);
});

it("The reader sees the selected wait alongside the local daily limit time", () => {
  vi.setSystemTime(new Date(2029, 11, 31, 23, 30));
  render();
  const p = livePanel();
  p.reading_reason = "daily-cap";
  p.retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
  p.next_step = { kind: "wait", control: null, sentence: "Ready in a few seconds." };
  p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: "Still settling." };
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step.sentence);
  expect(text()).toContain("You can check progress again at 08:05 tomorrow.");
  expect(text()).not.toMatch(/Check progress|Uses AI/);
  p.next_step.sentence = "Daily check limit reached.";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Daily check limit reached. Next step You can check progress again at 08:05 tomorrow.");
  expect(text()).not.toContain("You reached the daily limit");
});

it("The reader sees one complete withheld row for a combined, missing or stale detail", () => {
  render();
  const p = sample(14);
  p.reading_reason = null;
  p.next_step = null;
  const summary = "The latest progress check did not produce a reading.";
  const detail = "The check timed out.";
  delete p.session.annotation_reading_withheld;
  emit(panelSchema.parse(p));
  expect(textRows()).toContain(summary);
  p.session.annotation_reading_withheld = detail;
  p.drift_view.stale = { kind: "work", before: null };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain(detail);
  expect(text()).not.toContain(summary);
  p.drift_view.stale = null;
  p.session.annotation_reading_withheld = summary + " " + detail;
  emit(panelSchema.parse(p));
  expect(textRows()).toContain(p.session.annotation_reading_withheld);
  expect(text().split(summary)).toHaveLength(2);
});

const restoreStore = "Restore access to the Compass store before checking progress.";
const selectedWait = "Ready in a few seconds.";
const noEvents = "This agent sends no events, so Check progress opens only while it runs.";

it.each([false, true])("The reader sees the CLI requirement before any pause advice (high monitor %s)", high => {
  render();
  const p = livePanel();
  if (high) p.drift_view.pill = { source: "monitor", level: "high" };
  const sentence = "Nothing in this panel changes it: a progress check needs the Claude Code or Codex CLI working on this machine.";
  p.reading_route!.provider = null;
  p.reading_route!.model = null;
  p.next_step = { control: null, sentence };
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence };
  for (const policy of ["model-calls-paused", null]) {
    p.reading_reason = policy;
    emit(panelSchema.parse(p));
    expect(textRows()).toContain(sentence);
    expect(text()).not.toMatch(/paused|Resume AI|Compass board|Next step|Uses AI|Check progress/);
  }
  p.reading_reason = "model-calls-paused";
  p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: selectedWait };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain(sentence);
  expect(text()).not.toMatch(/Resume AI|Compass board/);
  p.next_step = null;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Resume AI use on the Compass board.");
});

it.each([
  ["store-unavailable", selectedWait, restoreStore],
  ["store-unavailable", noEvents, restoreStore],
  ["daily-cap", selectedWait, "You reached the daily limit for checks."],
  ["run-disabled", selectedWait, "Restart Compass with checks enabled."],
  ["model-calls-paused", selectedWait, "Resume AI use on the Compass board."],
  ["without policy", noEvents, ""],
])("The reader sees the selected wait (%s, “%s”) on both cards", (policy, sentence, advice) => {
  render();
  for (const high of [false, true]) {
    const p = livePanel();
    if (high) p.drift_view.pill = { source: "monitor", level: "high" };
    p.reading_reason = policy === "without policy" ? null : policy;
    if (policy === "daily-cap") {
      vi.setSystemTime(new Date(2029, 11, 31, 23, 30));
      p.retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
    }
    p.session.reading_eligibility = sentence === noEvents
      ? { ok: false, reason: "unobservable", until: null, sentence: "Check progress opens while this session runs." }
      : { ok: false, reason: "settling", until: 1001, sentence: "Still settling." };
    p.next_step = { kind: "wait", control: null, sentence };
    emit(panelSchema.parse(p));
    expect(text().split(sentence)).toHaveLength(2);
    if (advice) expect(text()).toContain(advice);
    if (policy === "daily-cap") expect(text()).toContain("You can check progress again at 08:05 tomorrow.");
    expect(text()).not.toMatch(/Still settling|opens while this session runs|saved settings|Uses AI/);
    expect(view.root.findAll(n => n.props.accessibilityRole === "button" && /^Check progress/.test(n.props.accessibilityLabel))).toHaveLength(0);
  }
});

it.each([true, false])("The reader sees the store refusal from eligibility alone (saved check %s)", saved => {
  render();
  const p = saved ? ready() : livePanel();
  p.reading_reason = "store-unavailable";
  p.next_step = null;
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: restoreStore };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain(restoreStore);
  expect(text()).not.toMatch(/saved settings|daily checks left|Uses AI/);
});

it.each([true, false])("The reader sees an active hold beside pause even without a Resume step (saved check %s)", saved => {
  render();
  const p = saved ? sample(14) : livePanel();
  p.reading_reason = "model-calls-paused";
  if (!saved) p.next_step = null;
  p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: selectedWait };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("AI use is paused. " + selectedWait);
  expect(text()).toContain("Resume AI use on the Compass board.");
  p.session.reading_eligibility.ok = true;
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("AI use is paused.");
  expect(text()).not.toContain(selectedWait);
});

it("The reader keeps the cap reason when a wait describes work or a saved reading", () => {
  render();
  for (const p of [ready(), livePanel()]) {
    p.reading_reason = "daily-cap";
    p.next_step = { kind: "wait", control: p.drift_view.reading ? null : "check-progress", sentence: "Let the session work." };
    emit(panelSchema.parse(p));
    expect(textRows()).toContain("You reached the daily limit for checks.");
    expect(text()).not.toContain(p.next_step.sentence);
  }
});

it("The reader keeps advice for a known hold and for mismatched or blank refusal text", () => {
  render();
  const p = livePanel();
  p.next_step = { kind: "wait", control: null, sentence: selectedWait };
  p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: selectedWait };
  emit(panelSchema.parse(p));
  expect(textRows()).toContain("Wait for the session to settle for a few seconds, then check progress again.");
  for (const sentence of ["Another refusal.", null]) {
    p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence };
    if (!sentence) p.next_step = null;
    emit(panelSchema.parse(p));
    expect(textRows()).toContain("Check the session on the Compass board.");
  }
});

it("The reader keeps pause guidance when a missing provider has no first refusal", () => {
  render();
  for (const p of [ready(), livePanel()]) {
    p.reading_route!.provider = null;
    p.reading_reason = "model-calls-paused";
    const sentence = "Let the session do more work.";
    const steps = p.drift_view.reading ? [{ control: null, sentence }] : [
      { kind: "wait", control: null, sentence },
      { control: "check-progress", sentence },
      { control: null, sentence: " " },
    ];
    for (const step of steps) {
      p.next_step = step;
      emit(panelSchema.parse(p));
      expect(text()).toContain("Resume AI use on the Compass board.");
    }
  }
});

for (const sentence of [
  "You sent a later message. If it changes your goal, edit the goal to include it. If it doesn't, keep the goal on the Compass board. Then check progress again.",
  "Settle the direction on the Compass board, then check progress again.",
]) {
  it.each(["settled", "Keep", "line", "failure", "eligibility", "save", "setup reason", "setup step"])(
    `The reader sees one location with %s advice saying “${sentence}”`, async field => {
      if (field.startsWith("setup")) {
        const problem = field === "setup reason" ? { reason: sentence, next: "Try again." } :
          { reason: "Access changed.", next: sentence };
        const data = { title: "Alpha", provider: "claude", problem };
        const theme = { colors: {} } as PluginWorkspacePanelProps["theme"];
        act(() => { view = create(createElement(RenderedPanel, { data, theme, compact: false })); });
      } else {
        render();
        const p = field === "Keep" ? reviewPanel() : ready();
        const step = { kind: "edit-goal", control: "goal-editor", sentence };
        p.next_step = null;
        if (field === "line") {
          p.drift_view.lines = [{ key: "goal", state: "cant-tell" }];
          p.line_steps.goal = step;
        } else if (field === "failure") p.session.annotation_reading_withheld = sentence;
        else if (field === "eligibility") p.session.reading_eligibility = { ok: false, reason: "settling", sentence, until: null };
        else if (field !== "save") p.next_step = step;
        emit(p, field === "failure" ? "failed" : undefined);
        if (field === "Keep") expect(text()).toContain("Keep goal");
        if (field === "save") {
          await press("Edit goal");
          act(() => view.root.findByProps({ multiline: true }).props.onChangeText("Revised"));
          invoke.mockResolvedValueOnce({ state: "save-refused", reason: sentence });
          await press("Save goal");
        }
      }
      expect(text().split(sentence)).toHaveLength(2);
      plainBoardHelp(direction);
    });
}

it.each([9, 10, 14])("The reader sees the board's blocked instruction once in case %i", index => {
  render();
  const p = sample(index);
  const sentence = index === 14 ? "Resume AI use on the Compass board." :
    "Model calls are off for this run. Restart without --no-observer-model or its alias --no-harness-usage to allow a reading.";
  expect(p.session.reading_eligibility).toMatchObject({ ok: false, sentence });
  expect(p.next_step).toMatchObject({ kind: index === 14 ? "resume-ai" : "restart-model-calls", sentence });
  if (p.reading_job) {
    emit(p);
    expect(button("Cancel").disabled).toBe(false);
    expect(text()).not.toContain(sentence);
    p.reading_job = null;
  }
  emit(p);
  expect(text().split(sentence)).toHaveLength(2);
  expect(text()).toContain("Next step " + sentence);
  expect(text()).not.toMatch(/Restart Compass with checks enabled|Uses AI/);
});

it("The reader waits for the next update when a first check has no reset time", () => {
  render();
  const p = livePanel();
  p.reading_reason = "daily-cap";
  p.next_step = { kind: "wait", control: null, sentence: "Daily check limit reached." };
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: p.next_step.sentence };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Daily check limit reached. Next step Wait for the next update.");
  expect(text()).not.toMatch(/tomorrow|Check progress|Uses AI/);
});

it("The reader waits until the same local time for a settled direction and a changed record", () => {
  vi.setSystemTime(new Date(2030, 0, 1, 7, 30));
  render();
  const p = settledSample(12);
  const retry = "Check progress again to see whether the later direction still matters.";
  p.drift_view.analysis!.reasons = ["later-direction"];
  p.next_step = { control: "check-progress", sentence: retry };
  emit(panelSchema.parse(p));
  expect(text()).toContain(retry);
  p.reading_reason = "daily-cap";
  p.retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: "Daily check limit reached." };
  p.next_step.control = null;
  emit(panelSchema.parse(p));
  const wait = "Next step You can check progress again at 08:05.";
  expect(text().split(wait)).toHaveLength(2);
  expect(text()).not.toMatch(/Check progress again|Uses AI/);
  p.drift_view.analysis!.reasons.push("record-changed");
  p.next_step = { kind: "wait", control: null, sentence: "Daily check limit reached." };
  emit(panelSchema.parse(p));
  expect(text().split(wait)).toHaveLength(2);
  expect(text()).not.toMatch(/Check progress again|Uses AI/);
});

it("The reader can recheck a counted Codex departure without a matching line", () => {
  render();
  const p = ready();
  p.session.harness = p.drift_view.harness = "codex";
  Object.assign(p.drift_view, { pill: null, analysis: null, departures: ["goal"], lines: [] });
  emit(panelSchema.parse(p));
  expect(text()).not.toMatch(/No departure found|Steer back|Put in composer/);
  expect(text()).toContain("Departure evidence unavailable");
  expect(text().split("Compass found 1 departure.")).toHaveLength(2);
  expect(button("Check progress again").disabled).toBe(false);
  p.drift_view.lines = [{ key: "other", state: "cant-tell" }];
  emit(panelSchema.parse(p));
  expect(text()).toContain("Departure evidence unavailable");
  expect(button("Check progress again").disabled).toBe(false);
  p.reading_reason = "daily-cap";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Compass found 1 departure.");
  expect(text()).not.toMatch(/No departure found|Check progress again|Uses AI/);
});

it("The reader can edit a vague Codex goal but can only retry a counted departure when eligible", () => {
  focus = "b";
  render();
  const p = settledSample(11);
  const vague = sample(13);
  p.line_steps = {};
  p.session.annotation_goal = vague.session.annotation_goal;
  Object.assign(p.drift_view, { stale: null, departures: ["line_1"], lines: vague.drift_view.lines });
  p.next_step = vague.next_step;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Departure evidence unavailable");
  expect(text()).toContain("Compass found 1 departure.");
  expect(button("Edit goal").disabled).toBe(false);
  expect(text()).not.toMatch(/Check progress again|Uses AI/);

  p.drift_view.analysis = vague.drift_view.analysis;
  emit(panelSchema.parse(p));
  expect(button("Edit goal").disabled).toBe(false);
  expect(button("Check progress again").disabled).toBe(false);
});

it("The reader sees the conditional Keep instruction once and can choose either action", () => {
  render();
  const p = reviewPanel();
  p.next_step!.kind = "edit-goal";
  emit(panelSchema.parse(p));
  expect(text()).toContain(p.next_step!.sentence);
  expect(text().split("If it doesn't, keep the goal")).toHaveLength(2);
  expect(button("Edit goal").disabled).toBe(false);
  expect(button("Keep goal").disabled).toBe(false);
});

it("The reader keeps the fallback restart step if a saved check has blank advice", () => {
  render();
  const p = ready();
  p.reading_reason = "run-disabled";
  p.next_step = { kind: "restart-model-calls", control: null, sentence: " " };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step Restart Compass with checks enabled.");
});

it("The reader still sees why a Claude Code level was withheld beside a count without lines", () => {
  render();
  const p = ready();
  p.drift_view.pill = null;
  p.drift_view.analysis = { level: "not_enough", reasons: ["scan-incomplete"], withheld: true };
  p.drift_view.departures = ["goal"];
  p.drift_view.lines = [];
  emit(panelSchema.parse(p));
  expect(text()).toMatch(/Can't tell.*Compass found 1 departure.*The record was not read in full/);
  expect(text()).not.toContain("Departure evidence unavailable");
});

it.each(["typed", "untyped"])("The reader waits at the daily limit even if the saved check still asks for a restart (%s)", source => {
  render();
  const p = ready();
  p.reading_reason = "daily-cap";
  p.next_step = source === "typed"
    ? { kind: "restart-model-calls", control: null, sentence: "Restart Compass with checks enabled." }
    : { control: null, sentence: sample(10).next_step!.sentence };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step Wait for the next update.");
  expect(text()).not.toContain("Restart");
});

it.each(["without", "with"])("The reader sees the wait last after Keep fails at the daily limit %s a reset time", async reset => {
  vi.setSystemTime(new Date(2030, 0, 1, 7, 30));
  render();
  const p = reviewPanel();
  emit(panelSchema.parse(p));
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The list changed." });
  await press("Keep goal");
  expect(text()).toContain(p.next_step!.sentence);
  p.reading_reason = "daily-cap";
  if (reset === "with") p.retry_at = new Date(2030, 0, 1, 8, 5).getTime() / 1000;
  p.session.reading_eligibility = { ok: false, reason: null, until: null, sentence: "Daily check limit reached." };
  emit(panelSchema.parse(p));
  const card = text().split("Is it on track? ")[1].split(" At a glance")[0];
  const wait = reset === "with" ? "You can check progress again at 08:05." : "Wait for the next update.";
  expect(card).toContain("The list changed. " + boardKeepReview);
  expect(card).not.toMatch(/Then check progress again|Check progress|Uses AI/);
  expect(card.split("Next step")).toHaveLength(2);
  expect(card.endsWith("Next step " + wait)).toBe(true);
});

it("The reader sees the labelled Keep refusal and retry when the store is unavailable", async () => {
  render();
  const p = reviewPanel();
  emit(panelSchema.parse(p));
  invoke.mockResolvedValueOnce({ state: "keep-refused", reason: "The list changed." });
  await press("Keep goal");
  p.reading_reason = "store-unavailable";
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step The list changed. " + p.next_step!.sentence);
});

it("The reader gets the full typed restart step when eligibility gives the standard instruction", () => {
  render();
  const p = sample(10);
  p.reading_job = null;
  const restart = p.next_step!.sentence + " Reopen the session.";
  p.next_step!.sentence = restart;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step " + restart);
});

const boardRestart = sample(10).next_step!.sentence;
it.each([
  ["an untyped step and eligibility", boardRestart, boardRestart],
  ["eligibility alone", null, boardRestart],
  ["an untyped step alone", boardRestart, null],
  ["a padded untyped step", ` ${boardRestart} `, null],
  ["padded eligibility", null, ` ${boardRestart} `],
])("The reader sees one board restart instruction from %s", (_, step, held) => {
  render();
  const p = sample(10);
  p.reading_job = null;
  p.next_step = step ? { control: null, sentence: step } : null;
  if (held) p.session.reading_eligibility!.sentence = held;
  else p.session.reading_eligibility = null;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step " + boardRestart);
  expect(text().split("Restart")).toHaveLength(2);
  expect(text()).not.toMatch(/Restart Compass with checks enabled|Uses AI/);
});

it("The reader waits at the daily limit when a first check still suggests resuming AI", () => {
  render();
  const p = livePanel();
  p.reading_reason = "daily-cap";
  p.next_step = sample(14).next_step;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step Wait for the next update.");
  expect(text()).not.toMatch(/Resume AI|Uses AI/);
});

it("The reader sees how to resume AI when a first paused check has no step", () => {
  render();
  const p = sample(2);
  p.reading_reason = "model-calls-paused";
  p.next_step = null;
  emit(panelSchema.parse(p));
  expect(text()).toContain("AI use is paused. Next step Resume AI use on the Compass board.");
  expect(text()).not.toContain("Uses AI");
});

it("The reader keeps unrelated eligibility advice alongside the fallback restart", () => {
  render();
  const p = ready();
  p.reading_reason = "run-disabled";
  p.next_step = { control: null, sentence: "Restart your terminal." };
  p.session.reading_eligibility = { ok: false, reason: "settling", until: 1001, sentence: "Still settling." };
  emit(panelSchema.parse(p));
  expect(text()).toContain("Still settling. Next step Restart Compass with checks enabled.");
  expect(text()).not.toContain("Restart your terminal.");
});

it("The reader waits if the limit arrives before the Keep refusal and sees the retry again when it lifts", async () => {
  render();
  const p = reviewPanel();
  emit(p);
  let finish!: (answer: object) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await press("Keep goal");
  emit({ ...p, reading_reason: "daily-cap" });
  await act(async () => { finish({ state: "keep-refused", reason: "The list changed. Then check progress again." }); });
  expect(text()).toContain("The list changed.");
  expect(text()).toContain("Next step Wait for the next update.");
  expect(text()).not.toContain("Then check progress again.");
  emit(p);
  expect(text()).toContain(p.next_step!.sentence);
  expect(text()).not.toContain("Wait for the next update.");
});

it("The reader sees one restart when eligibility gives just the instruction", () => {
  render();
  const p = sample(10);
  p.reading_job = null;
  p.next_step = null;
  const restart = "Restart without --no-observer-model or its alias --no-harness-usage to allow a reading.";
  p.session.reading_eligibility!.sentence = restart;
  emit(panelSchema.parse(p));
  expect(text()).toContain("Next step " + restart);
  expect(text().split("Restart")).toHaveLength(2);
});
