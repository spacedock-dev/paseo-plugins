import { readFileSync } from "node:fs";
import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompassPanel } from "../client/data";
import contribute from "../index.server";
import { departureEvidence, type Panel, type PanelEvent } from "../shared/compass";
import { board, unchangedCopy } from "./board";

const examples = JSON.parse(readFileSync(new URL("./fixtures/paseo-session-v1.json", import.meta.url), "utf8"));
const target = { workspaceId: "demo", agentId: "offscreen" };
const note = "In the composer below. Edit it if you like, then send. Nothing is sent until you do.";
const sent = "Sent. Give the agent a turn, then check progress again.";
const refusal = "Compass could not record the copy. Your clipboard and composer are unchanged.";
const composerRefusal = "Compass could not put the message in the composer. Your clipboard and composer are unchanged.";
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
let shortId: boolean;
let snapshot: Extract<PanelEvent, { state: "panel" }>;
let fake: Awaited<ReturnType<typeof board>>;
let correction: object, registered: object;
let visible: boolean;
let focused: string | undefined;
const watchStarted = vi.fn();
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
  useWorkspaceLayout: () => ({ focused, visible }),
  useAgent: () => ({ title: "Demo", provider: panel.session.harness, status: "idle" }),
  useSubscription: (_contract: unknown, _input: object, receive: typeof push) => {
    useEffect(() => { watchStarted(); }, []);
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
  shortId = false;
  visible = true;
  focused = undefined;
  clipboard.mockResolvedValue(undefined);
  composers.mockReturnValue([composer]);
  composer.focus.mockResolvedValue(undefined);
  refetch.mockResolvedValue(tail());
  agentRef.mockImplementation(id => ({
    timeline: { refetch: id === target.agentId ? refetch : async () => ({ ...tail(), agentId: id }) }, send,
  }));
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
    runtimeInfo: { sessionId: shortId ? panel.session.sid : panel.session.resume_id ?? panel.session.sid },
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
async function open(provider = "claude", compact = false, departure = true, undated = false) {
  panel = structuredClone(examples[provider === "claude" ? 1 : 11].body);
  panel.reading_job = null;
  if (undated) panel.checked_at = null;
  Object.assign(panel.drift_view, { unsettled: false, unsettled_count: 0 });
  panel.drift_view.stale = null;
  if (departure) {
    panel.drift_view.pill = { source: "analysis", level: "high", so_far: false };
    panel.drift_view.departures = ["goal"];
    panel.drift_view.lines = [{ key: "goal", state: "departs", clause: "Keep the payment API" }];
  }
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  await display(compact);
}
function text() {
  return view.root.findAll(n => String(n.type) === "Text").map(n => n.props.children).join(" ");
}
function control(accessibilityLabel: string) {
  return view.root.findByProps({ accessibilityRole: "button", accessibilityLabel });
}
function button(label: string) {
  return control(label).props;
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

// Deliver the daemon's actual binding on each watch update.
async function pollPanel() {
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  expect(snapshot.state).toBe("panel");
  act(() => push(snapshot));
  await settle();
}

function disableCi() {
  const route = panel.reading_route!;
  route.ci_read = "off";
  route.disclosure_parts = route.disclosure_parts!.filter(part => !part.startsWith("GitHub or GitLab:"));
  route.disclosure = route.disclosure_parts.join(" ");
}

it("The reader keeps the running check's notice when CI reading changes", async () => {
  await open("claude", false, false);
  panel.reading_job = structuredClone(examples[1].body.reading_job);
  await pollPanel();
  expect(text()).toContain("GitHub or GitLab:");
  disableCi();
  panel.reading_job!.phase = "waiting";
  await pollPanel();
  expect(text()).toContain("Waiting for Claude");
  expect(text()).toContain("GitHub or GitLab:");
  expect(text()).not.toContain(panel.reading_route!.disclosure);
});

const nextStep = "Keep a copy of your goal outside Compass.";
const message = "Compass cannot match this goal to one Claude Code session. " + nextStep;
const goalEditor = () => view.root.findByProps({ multiline: true }).props;

async function editFirstGoal(harness = "claude", resumeId: string | null = examples[1].body.session.resume_id) {
  shortId = true;
  panel = structuredClone(examples[harness === "claude" ? 1 : 11].body);
  panel.reading_job = null;
  panel.draft = null;
  panel.next_step = { sentence: "Write down your goal.", control: "goal-editor" };
  Object.assign(panel.session, { annotation_goal: null, annotation_revision: null, resume_id: resumeId });
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  await display();
  await press("Edit goal");
  act(() => goalEditor().onChangeText("Keep this goal"));
}

function answerSave(body: object, status = 200) {
  const fallback = fake.answer;
  fake.answer = path => path === "/api/annotate" ? { status, body } : fallback(path);
}

function expectSetupWithoutCheck() {
  expect(text()).toContain("Choose a CLI provider on the Compass board");
  expect(view.root.findAll(n => n.props.accessibilityRole === "button" &&
    n.props.accessibilityLabel.startsWith("Check progress"))).toHaveLength(0);
  expect(posts("/api/reading")).toHaveLength(0);
}

async function loseDestination() {
  Object.assign(panel.reading_route!, { words_destination: undefined, destination: undefined,
    disclosure: "Compass cannot name the destination." });
  await pollPanel();
  expectSetupWithoutCheck();
}

it.each(["saved goal", "draft"])("The reader can edit and save a %s after the destination disappears", async kind => {
  panel = structuredClone(examples[kind === "draft" ? 2 : 1].body);
  panel.reading_job = null;
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  await display();
  await loseDestination();
  await press("Edit goal");
  act(() => goalEditor().onChangeText("Keep this goal"));
  answerSave({ ok: true, persisted: true, outcome: "stored", saved_revision: 2 });
  await press("Save goal");
  expect(posts("/api/annotate")).toMatchObject([{ goal: "Keep this goal" }]);
  panel.session.annotation_goal = "Keep this goal";
  panel.session.annotation_revision = 2;
  panel.draft = null;
  await pollPanel();
  expectSetupWithoutCheck();
});

it("The reader can keep a fully reviewed goal after the destination disappears", async () => {
  panel = structuredClone(examples[12].body);
  panel.keep_goal = JSON.parse(readFileSync(new URL("./fixtures/keep-goal.json", import.meta.url), "utf8"));
  panel.drift_view.unsettled_count = panel.keep_goal!.messages.length;
  snapshot = await rpc.get("panel")!(target) as typeof snapshot;
  await display();
  await loseDestination();
  answerSave({ ok: true, persisted: true, outcome: "stored" });
  await press("Keep goal");
  expect(posts("/api/annotate")).toEqual([panel.keep_goal!.request]);
  await pollPanel();
  expectSetupWithoutCheck();
});

it.each(["Copy", "Put in composer"])("The reader can use %s after the destination disappears", async label => {
  await open();
  await loseDestination();
  await press(label);
  expect(label === "Copy" ? clipboard : composer.insertText).toHaveBeenCalledWith(starter);
  expect(posts()).toHaveLength(1);
  expectSetupWithoutCheck();
});

it.each(["claude", "codex"])("The reader saves the first %s goal with proof only for Claude Code", async harness => {
  const id = harness === "claude" ? examples[1].body.session.resume_id : examples[11].body.session.sid;
  const save = vi.fn(rpc.get("save")!);
  rpc.set("save", save);
  answerSave({ ok: true, persisted: true, outcome: "stored", saved_revision: 1 });
  await editFirstGoal(harness, id);
  await press("Save goal");
  const proof = harness === "claude" ? { expected_resume_id: id } : {};
  expect(save.mock.calls).toStrictEqual([[{ ...target, binding: snapshot.binding, revision: 0, goal: "Keep this goal", ...proof }]]);
  expect(posts("/api/annotate")).toStrictEqual([{
    harness, sid: panel.session.sid, expected_revision: 0, goal: "Keep this goal", ...proof,
  }]);
  expect(text()).toContain("Reading Compass");
});

const originalId: string = examples[1].body.session.resume_id;
it.each([
  { scenario: "legacy panel", viewed: originalId, replaced: true, legacy: true },
  { scenario: "changed transcript", viewed: originalId, replaced: true },
  { scenario: "missing ID", viewed: null, replaced: false },
  { scenario: "newly available ID", viewed: null, replaced: true },
])("The reader keeps the first draft without posting when proof cannot be verified ($scenario)",
  async ({ viewed, replaced, legacy }) => {
    if (legacy) {
      const save = rpc.get("save")!;
      rpc.set("save", input => {
        const request = { ...input };
        if ("expected_resume_id" in request) delete request.expected_resume_id;
        return save(request);
      });
    }
    await editFirstGoal("claude", viewed);
    if (replaced) panel.session.resume_id = panel.session.sid + "-other";
    await press("Save goal");
    expect(posts("/api/annotate")).toEqual([]);
    expect(text()).toContain(nextStep);
    expect(goalEditor().value).toBe("Keep this goal");
  });

it.each([message, undefined, "  ", 7])("The reader keeps the draft and sees guidance for board message %j", async advice => {
  answerSave({ ok: true, persisted: false, outcome: "refused", revision: null,
    reason: { code: "unmatchable_session", message: advice } });
  await editFirstGoal();
  await press("Save goal");
  expect(text()).toContain(advice === message ? message : nextStep);
  expect(goalEditor().value).toBe("Keep this goal");
});

it.each([
  [403, "refused", "unmatchable_session"],
  [200, "unreadable", "unmatchable_session"],
  [200, "refused", "too_many_lines"],
] as const)("The reader gets no transcript advice for %s %s %s", async (status, outcome, code) => {
  answerSave({ ok: true, persisted: false, outcome, revision: null, reason: { code, message } }, status);
  await editFirstGoal();
  await press("Save goal");
  expect(text()).toContain("Compass couldn't save this goal.");
  expect(text()).not.toContain(nextStep);
});

it("The reader sees the usual save error for an unrelated RPC state", async () => {
  rpc.set("save", async () => ({ state: "unavailable", reason: message }));
  await editFirstGoal();
  await press("Save goal");
  expect(text()).toContain("Compass couldn't save this goal.");
  expect(text()).not.toContain(nextStep);
});

it.each(["before", "after"])("The reader can save an edit %s a watch reports a CI reading change", async when => {
  await open("claude", false, false);
  const fallback = fake.answer;
  fake.answer = path => path === "/api/annotate"
    ? { status: 200, body: { ok: true, persisted: true, outcome: "stored", saved_revision: 2 } } : fallback(path);
  await press("Edit goal");
  const editor = () => view.root.findByProps({ multiline: true }).props;
  act(() => editor().onChangeText("Keep this goal"));
  disableCi();
  if (when === "after") await pollPanel();
  expect(text()).not.toContain("The session or board changed.");
  expect(editor().value).toBe("Keep this goal");
  await press("Save goal");
  expect(posts("/api/annotate")).toMatchObject([{ goal: "Keep this goal", expected_revision: 1 }]);
});

it.each(["open", "closed", "closing"])("The reader sees a CI reading change before sending with What is sent %s", async state => {
  await open("claude", false, false);
  const fallback = fake.answer;
  fake.answer = path => path === "/api/reading"
    ? { status: 202, body: { ok: true, job: examples[1].body.reading_job } } : fallback(path);
  disableCi();
  await pollPanel();
  if (state !== "closed") await press("What is sent");
  expect(text()).not.toContain("GitHub or GitLab:");
  panel.reading_route = structuredClone(examples[1].body.reading_route);
  if (state === "closing") {
    const close = button("What is sent").onPress;
    snapshot = await rpc.get("panel")!(target) as typeof snapshot;
    act(() => { push(snapshot); close(); });
  } else await pollPanel();
  if (state !== "open") {
    await press("Check progress again");
    expect(posts("/api/reading")).toEqual([]);
  }
  expect(text()).toContain("GitHub or GitLab:");
  expect(text()).toContain("Check settings changed. Review What is sent");
  await press("Check progress again");
  expect(posts("/api/reading")).toHaveLength(1);
});

it.each(["race", "scripted409", "missing", "beforeRead"])(
  "The reader reviews newly enabled CI before retrying a refused check (%s)", async mode => {
    await open("claude", false, false);
    const enabled = structuredClone(panel.reading_route!);
    disableCi();
    if (mode === "missing") delete panel.reading_route!.consent_token;
    else panel.reading_route!.consent_token = "a".repeat(64);
    await pollPanel();
    await press("What is sent");
    expect(text()).toContain(panel.reading_route!.disclosure);
    expect(text()).not.toContain("GitHub or GitLab:");
    await press("What is sent");

    const fallback = fake.answer;
    fake.answer = path => {
      if (path !== "/api/reading") return fallback(path);
      panel.reading_route = enabled;
      const requests = posts(path);
      const token = requests.at(-1).consent_token;
      if (!token) return { status: 400, body: { reason: "page-outdated" } };
      if (mode === "scripted409" ? requests.length === 1 : token !== enabled.consent_token) {
        return { status: 409, body: { reason: "send-settings-changed" } };
      }
      return { status: 202, body: { ok: true, job: examples[1].body.reading_job } };
    };
    if (mode === "beforeRead") panel.reading_route = enabled;
    await press("Check progress again");
    expect(text()).toContain("When the panel reloads");
    const count = mode === "beforeRead" ? 0 : 1;
    expect(posts("/api/reading")).toHaveLength(count);
    await pollPanel();
    await press("Check progress again");
    expect(posts("/api/reading")).toHaveLength(count);
    expect(text()).toContain("Check settings changed. Review What is sent");
    expect(text()).toContain("GitHub or GitLab:");
    await press("Check progress again");
    expect(posts("/api/reading")).toHaveLength(count + 1);
    expect(posts("/api/reading").at(-1).consent_token).toBe(enabled.consent_token);
  },
);

it("The reader leaves a refused check's disclosure behind when switching boards", async () => {
  await open("claude", false, false);
  await press("What is sent");
  disableCi();
  await press("Check progress again");
  expect(text()).toContain("When the panel reloads");
  const other = await rpc.get("panel")!(target) as typeof snapshot;
  act(() => push({ ...other, port: other.port + 1 }));
  expect(text()).not.toContain("Check settings changed");
  expect(text()).not.toContain(other.panel.reading_route!.disclosure);
});

it.each(["Copy", "Put in composer"])("The reader can use %s after CI reading changes before the next poll", async label => {
  await open("codex");
  disableCi();
  await press(label);
  expect(posts()).toMatchObject([{ receipt }]);
  expect(label === "Copy" ? clipboard : composer.insertText).toHaveBeenCalledWith(starter);
});

it("The reader can copy the same Codex preview after a CI reading change", async () => {
  await open("codex");
  disableCi();
  await pollPanel();
  expect(posts("/api/correction")).toHaveLength(1);
  await press("Copy");
  expect(posts()).toMatchObject([{ receipt }]);
  expect(clipboard).toHaveBeenCalledWith(starter);
});

it.each([note, sent])("The reader keeps the Steer back status after a CI reading change (%s)", async status => {
  await open("codex");
  if (status === sent) refetch.mockResolvedValueOnce(tail()).mockResolvedValueOnce({ ...tail(21), entries: [row("user_message", 21)] });
  await press("Put in composer");
  expect(text()).toContain(status);
  disableCi();
  await pollPanel();
  expect(text()).toContain(status);
  expect(text()).not.toContain("Put in composer");
  expect(posts("/api/correction")).toHaveLength(1);
  if (status === note) {
    await press("Copy");
    expect(clipboard).toHaveBeenCalledWith(starter);
  }
});

it("The reader keeps a pending Cancel and its reply when CI reading changes", async () => {
  let finish!: (result: object) => void;
  rpc.set("cancel", () => new Promise(resolve => { finish = resolve; }));
  await open("claude", false, false);
  panel.reading_job = structuredClone(examples[1].body.reading_job);
  await pollPanel();
  await press("Cancel");
  expect(button("Cancel").disabled).toBe(true);
  disableCi();
  await pollPanel();
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => finish({ state: "cancelling" }));
  expect(text()).toContain("Cancelling…");
});

it.each([
  { ok: true, registered: false }, { ...unchangedCopy, unchanged: false }, { ok: true }, { ok: true, unchanged: true },
])("The reader sees Copy refused after an earlier success when Claude replies %j", async body => {
  await open();
  await press("Copy");
  registered = body;
  await press("Copy");
  expect(posts()).toHaveLength(2);
  expect(clipboard.mock.calls).toEqual([[starter]]);
  expect(composer.insertText).not.toHaveBeenCalled();
  expect(text()).toContain(refusal);
});

for (const provider of ["claude", "codex"]) {
  const repeat = provider === "claude" ? unchangedCopy : { ok: true, registered: true };
  it.each([["Copy", "Copy"], ["Copy", "Put in composer"], ["Put in composer", "Copy"]])(
    `The reader can use %s then %s on the same ${provider} check`, async (first, second) => {
      await open(provider);
      await press(first);
      registered = repeat;
      await press(second);
      const copiedTwice = first === second;
      expect(clipboard.mock.calls).toEqual(copiedTwice ? [[starter], [starter]] : [[starter]]);
      expect(composer.insertText.mock.calls).toEqual(copiedTwice ? [] : [[starter]]);
      if (!copiedTwice) expect(text()).toContain(note);
      expect(button("Check progress again").disabled).toBe(false);
      if (provider === "codex") {
        const copy = { harness: provider, sid: panel.session.sid, receipt };
        expect(posts()).toEqual([copy, copy]);
      }
    });

  it(`The reader can refresh after a refused ${provider} repeat without replaying it`, async () => {
    await open(provider);
    await press("Copy");
    registered = provider === "claude" ? { ok: true, registered: false } : unchangedCopy;
    await press("Put in composer");
    expect(text()).toContain(composerRefusal);
    await press("Refresh");
    act(() => push(snapshot));
    await settle();
    expect(text()).not.toContain(composerRefusal);
    expect(text()).toContain("Steer back");
    expect(button("Check progress again").disabled).toBe(false);
    expect(posts()).toHaveLength(2);
    expect(clipboard.mock.calls).toEqual([[starter]]);
    expect(composer.insertText).not.toHaveBeenCalled();
    registered = repeat;
    await press("Put in composer");
    expect(composer.insertText.mock.calls).toEqual([[starter]]);
  });

  it(`The reader can retry a refused Copy after inserting a ${provider} draft`, async () => {
    await open(provider);
    await press("Put in composer");
    registered = { ok: true, registered: false };
    await press("Copy");
    expect(text()).toContain(refusal);
    const newReceipt = "d".repeat(64);
    correction = { ...correction, copy_receipt: newReceipt };
    await press("Refresh");
    act(() => push(snapshot));
    await settle();
    expect(text()).toContain(note);
    expect(clipboard).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(2);
    expect(posts("/api/correction")).toHaveLength(2);
    registered = repeat;
    await press("Copy");
    expect(posts()).toHaveLength(3);
    expect(clipboard.mock.calls).toEqual([[starter]]);
    expect(composer.insertText.mock.calls).toEqual([[starter]]);
    if (provider === "codex") expect(posts().at(-1)).toEqual({ harness: provider, sid: panel.session.sid, receipt: newReceipt });
  });

  it(`The reader still sees Sent after refreshing a refused Copy of a ${provider} draft`, async () => {
    await open(provider);
    await press("Put in composer");
    registered = { ok: false };
    await press("Copy");
    expect(text()).toContain(refusal);
    refetch.mockResolvedValue({ ...tail(21), entries: [row("user_message", 21)] });
    await press("Refresh");
    act(() => push(snapshot));
    await settle();
    expect(text()).toContain(sent);
    expect(posts()).toHaveLength(2);
    expect(composer.insertText).toHaveBeenCalledOnce();
    expect(clipboard).not.toHaveBeenCalled();
  });

  for (const label of ["Put in composer", "Copy"]) {
    it(`The reader can use ${label} once per press for ${provider} over a file tab`, async () => {
      const compact = provider === "codex";
      const register = vi.fn(rpc.get("register")!);
      rpc.set("register", register);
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
      expect(register.mock.calls).toEqual([[{ ...target, binding: snapshot.binding, evidence: departureEvidence(snapshot.panel), revision: 1,
        checked_at: panel.checked_at, ...(provider === "claude" && { text: starter }) }]]);
      expect(posts()).toEqual([{ ...key, ...(provider === "codex" ? { receipt } : { text: starter }) }]);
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
    it.each(["work-revision", "intent", "withdrawn", "revision_read", "unsettled", "no-departures"])(
      `The reader cannot use ${label} for ${provider} after Compass marks the displayed check out of date (%s)`, async kind => {
        await open(provider);
        markStale(kind);
        await press(label);
        expect(posts()).toEqual([]);
        expect(composer.insertText).not.toHaveBeenCalled();
        expect(clipboard).not.toHaveBeenCalled();
        expect(watchStarted).toHaveBeenCalledTimes(2);
        act(() => push({ ...snapshot, panel }));
        expect(text()).toContain("Out of date");
        expect(text()).not.toContain("Steer back");
      });
    it.each([{ ok: true }, { ok: false, registered: true }, { ok: true, registered: false }])(
      `The reader keeps both destinations unchanged when ${provider} refuses ${label} (%j)`, async body => {
        registered = body;
        await open(provider);
        await press(label);
        expect(posts()).toHaveLength(1);
        const message = label === "Copy" ? refusal : composerRefusal;
        expect(text()).toContain(message);
        expect(clipboard).not.toHaveBeenCalled();
        expect(composer.insertText).not.toHaveBeenCalled();
        expect(button("Refresh").disabled).toBe(false);
        await press("Refresh");
        expect(posts()).toHaveLength(1);
        act(() => push(snapshot));
        await settle();
        expect(text()).not.toContain(message);
        expect(button(label).disabled).toBe(false);
        expect(button("Check progress again").disabled).toBe(false);
      });
  }
}

it.each(["empty", "late"])("The reader can retry Copy when the preview is %s and reopen without another preview", async how => {
  await open();
  await press("Put in composer");
  registered = { ok: false };
  await press("Copy");
  expect(text()).toContain(refusal);
  const preview = vi.fn(rpc.get("correction")!);
  rpc.set("correction", preview);
  let finish!: (answer: object) => void;
  if (how === "late") preview.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  else correction = { ok: true, parts: ["   "] };
  await press("Refresh");
  act(() => push(snapshot));
  await settle();
  expect(preview).toHaveBeenCalledOnce();
  const copies = () => view.root.findAllByProps({ accessibilityRole: "button", accessibilityLabel: "Copy" });
  expect(copies()).toHaveLength(0);
  visible = false;
  await display();
  if (how === "late") {
    finish({ state: "correction", parts: [starter] });
    await settle();
  }
  correction = { ok: true, parts: [starter] };
  visible = true;
  await display();
  expect(preview).toHaveBeenCalledTimes(2);
  expect(button("Copy").disabled).toBe(false);
  visible = false;
  await display();
  visible = true;
  await display();
  expect(text()).toContain(note);
  expect(copies()).toHaveLength(0);
  expect(preview).toHaveBeenCalledTimes(2);
  expect(posts()).toHaveLength(2);
});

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
  expect(text()).not.toContain(composerRefusal);
  expect(toast.error).not.toHaveBeenCalled();
  expect(posts()).toHaveLength(1);
});
it("The reader sees both Steer back buttons dim only while Copy is pending", async () => {
  let finish!: () => void;
  clipboard.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await open();
  const labels = ["Copy", "Put in composer"];
  const opacity = (label: string) => Object.assign({}, ...button(label).style).opacity ?? 1;
  await press("Copy");
  for (const label of labels) {
    expect(button(label).disabled).toBe(true);
    expect(opacity(label)).toBeLessThan(1);
    expect(opacity(label)).toBeGreaterThan(0);
  }
  await act(async () => finish());
  for (const label of labels) expect(opacity(label)).toBe(1);
});
it("The reader can close Explorer and retry Copy without a stale timeout", async () => {
  clipboard.mockReturnValueOnce(new Promise<void>(() => {}));
  await open();
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  await press("Copy");
  expect(clipboard).toHaveBeenCalledOnce();
  visible = false;
  await display();
  expect(vi.getTimerCount()).toBe(timers);
  visible = true;
  await display();
  await press("Copy");
  expect(toast.show).toHaveBeenCalledWith("Copied the suggested message");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(toast.error).not.toHaveBeenCalled();
});
it.each(["succeeds", "fails"])("The reader sees no toast when Copy %s after closing Explorer", async outcome => {
  let finish!: () => void;
  clipboard.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
    finish = outcome === "succeeds" ? resolve : () => reject(new Error("denied"));
  }));
  await open();
  await press("Copy");
  visible = false;
  await display();
  await act(async () => finish());
  expect(toast.show).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});
it("The reader can copy after registration takes more than three seconds", async () => {
  const register = rpc.get("register")!;
  let release!: () => void;
  rpc.set("register", async input => {
    await new Promise<void>(resolve => { release = resolve; });
    return register(input);
  });
  await open("codex");
  vi.useFakeTimers();
  await press("Copy");
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(toast.error).not.toHaveBeenCalled();
  expect(clipboard).not.toHaveBeenCalled();
  await act(async () => release());
  await settle();
  expect(clipboard).toHaveBeenCalledWith(starter);
  expect(toast.show).toHaveBeenCalledWith("Copied the suggested message");
  expect(toast.error).not.toHaveBeenCalled();
});
it("The reader can retry after three seconds without a late copy confirmation", async () => {
  let finish!: () => void;
  clipboard.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await open("codex");
  vi.useFakeTimers();
  await press("Copy");
  expect(clipboard).toHaveBeenCalledWith(starter);
  await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(toast.error).toHaveBeenCalledWith("Paseo couldn't copy the suggested message.");
  expect(button("Put in composer").disabled).toBe(false);
  const timers = vi.getTimerCount();
  await press("Copy");
  expect(vi.getTimerCount()).toBe(timers);
  expect(posts()).toHaveLength(2);
  expect(toast.show).toHaveBeenCalledWith("Copied the suggested message");
  await act(async () => finish());
  expect(toast.show).toHaveBeenCalledOnce();
  expect(toast.error).toHaveBeenCalledOnce();
});
it("The reader sees a clipboard failure without a false copy confirmation", async () => {
  clipboard.mockRejectedValue(new Error("denied"));
  await open();
  vi.useFakeTimers();
  const timers = vi.getTimerCount();
  await press("Copy");
  expect(vi.getTimerCount()).toBe(timers);
  expect(button("Copy").disabled).toBe(false);
  expect(button("Put in composer").disabled).toBe(false);
  expect(toast.show).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("Paseo couldn't copy the suggested message.");
  expect(posts()).toHaveLength(1);
});
it("The reader sees Sent only for this agent's next user message, even after closing the phone overlay", async () => {
  await open("codex", true);
  vi.useFakeTimers();
  await press("Put in composer");
  expect(text()).toContain(note);
  expect(agentRef.mock.calls).toEqual([[target.agentId], [target.agentId]]);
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
  expect(view.root.findAllByProps({ accessibilityRole: "button", accessibilityLabel: "Copy" })).toHaveLength(0);
  expect(posts("/api/correction")).toHaveLength(1);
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
  expect(text()).toContain(composerRefusal);
});

it("The reader sees a host insertion error separately from a board refusal", async () => {
  composer.insertText.mockImplementation(() => { throw new Error("read only"); });
  await open();
  await press("Put in composer");
  expect(toast.error).toHaveBeenCalledWith("Paseo couldn't put the message in the composer.");
  expect(text()).not.toContain(composerRefusal);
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

function markStale(kind: string) {
  if (kind === "work-revision" || kind === "unsettled" || kind === "no-departures") {
    if (kind === "work-revision") panel.revision_read = 0;
    panel.drift_view.unsettled = kind === "unsettled";
    if (kind === "no-departures") panel.drift_view.departures = [];
    kind = "work";
  }
  if (kind === "revision_read") panel.revision_read = 0;
  else panel.drift_view.stale = { kind, before: panel.checked_at };
}

it.each(["work-revision", "intent", "withdrawn", "revision_read", "unsettled", "no-departures"])(
  "The reader gets a fresh read instead of a stale preview (%s)", async kind => {
    const preview = rpc.get("correction")!;
    rpc.set("correction", input => {
      markStale(kind);
      return preview(input);
    });
    await open();
    expect(posts("/api/correction")).toEqual([]);
    expect(text()).not.toContain(starter);
    expect(watchStarted).toHaveBeenCalledTimes(2);
  });

it("The reader can still copy after new entries alone", async () => {
  await open();
  panel.entries_since = 8;
  await press("Copy");
  expect(clipboard.mock.calls).toEqual([[starter]]);
  expect(posts()).toHaveLength(1);
});

for (const name of ["correction", "register"]) {
  it.each(["revision", "checked_at", "evidence"])(`The reader cannot request ${name} without the displayed %s`, async missing => {
    await open();
    const input: Record<string, unknown> = { ...target, binding: snapshot.binding, evidence: departureEvidence(snapshot.panel), revision: 1, checked_at: panel.checked_at,
      ...(name === "register" ? { text: starter } : { time_zone: "UTC", utc_offset_minutes: 0 }) };
    delete input[missing];
    const requests = fake.requests.length;
    await expect(async () => rpc.get(name)!(input)).rejects.toThrow();
    expect(fake.requests).toHaveLength(requests);
  });
}

it("The reader can copy while another client is waiting for its Codex preview", async () => {
  await open("codex");
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  const answer = fake.answer;
  fake.answer = path => path === "/api/correction" ? { ...answer(path), wait } : answer(path);
  const other = rpc.get("correction")!({ ...target, binding: snapshot.binding, evidence: departureEvidence(snapshot.panel), revision: 1,
    checked_at: panel.checked_at, time_zone: "UTC", utc_offset_minutes: 0 });
  pending.pop(); // Settle this second client's request separately.
  try {
    await vi.waitFor(() => expect(posts("/api/correction")).toHaveLength(2));
    await press("Copy");
    expect(posts()).toEqual([{ harness: "codex", sid: panel.session.sid, receipt }]);
    expect(clipboard.mock.calls).toEqual([[starter]]);
  } finally {
    release();
    await expect(other).resolves.toMatchObject({ state: "correction" });
  }
});

it.each(["revision", "time", "evidence"])("The reader needs a new Codex receipt after a change of %s", async field => {
  await open("codex");
  if (field === "revision") panel.session.annotation_revision = panel.revision_read = 2;
  else if (field === "evidence") panel.drift_view.lines![0].clause = "A different task";
  else panel.checked_at = 9999;
  const result = await rpc.get("register")!({ ...target, binding: snapshot.binding, evidence: departureEvidence(panel),
    revision: panel.session.annotation_revision, checked_at: panel.checked_at });
  expect(result).toEqual({ state: "registration-refused" });
  expect(posts()).toEqual([]);
});

it("The reader can copy the valid parts when the starter exceeds the limit", async () => {
  correction = { ok: true, starter: "x".repeat(9701), parts: ["Fallback", { entry: "private" }, " board suggestion."] };
  await open();
  expect(text()).toContain("Fallback board suggestion.");
  await press("Copy");
  expect(clipboard.mock.calls).toEqual([["Fallback board suggestion."]]);
});

it("The reader cannot copy oversized parts when the starter is missing", async () => {
  correction = { ok: true, parts: ["x".repeat(9701)] };
  await open();
  expect(view.root.findAllByProps({ accessibilityRole: "button", accessibilityLabel: "Copy" })).toHaveLength(0);
});

it.each(["ok", "registered"])("The reader cannot copy when %s is a string", async field => {
  registered = { ok: true, registered: true, [field]: "false" };
  await open();
  await press("Copy");
  expect(text()).toContain(refusal);
  expect(clipboard).not.toHaveBeenCalled();
  expect(posts()).toHaveLength(1);
});

it("The reader sees Refresh without a clipboard error when registration rejects", async () => {
  rpc.set("register", async () => { throw new Error("connection lost"); });
  await open();
  await press("Copy");
  expect(text()).toContain(refusal);
  expect(button("Refresh").disabled).toBe(false);
  expect(toast.error).not.toHaveBeenCalled();
  expect(clipboard).not.toHaveBeenCalled();
});

it.each(["revision", "time"])("The reader cannot preview another check after its %s changes", async field => {
  const preview = rpc.get("correction")!;
  rpc.set("correction", input => {
    if (field === "time") panel.checked_at = 9999;
    else panel.session.annotation_revision = panel.revision_read = 2;
    return preview(input);
  });
  await open();
  expect(posts("/api/correction")).toEqual([]);
  expect(text()).not.toContain(starter);
});

it("The reader cannot register an undated check once a dated one replaces it", async () => {
  await open("claude", false, true, true);
  panel.checked_at = 9999;
  await press("Copy");
  expect(posts()).toEqual([]);
  expect(clipboard).not.toHaveBeenCalled();
  expect(text()).toContain(refusal);
});

it("The reader sees the new goal's suggestion even when neither check has a time", async () => {
  await open("claude", false, true, true);
  await press("Put in composer");
  expect(text()).toContain(note);
  panel.session.annotation_revision = panel.revision_read = 2;
  correction = { ok: true, parts: ["New suggestion."] };
  act(() => push({ ...snapshot, panel }));
  await settle();
  expect(text()).toContain("New suggestion.");
  expect(text()).not.toContain(note);
});

it("The reader gets separate drafts for two agents with undated checks", async () => {
  const second = { insertText: vi.fn(), focus: vi.fn(async () => {}) };
  composers.mockImplementation(({ agentId }) => [agentId === target.agentId ? composer : second]);
  await open("claude", false, true, true);
  await press("Put in composer");
  focused = "second";
  panel.session.sid = panel.drift_view.sid = "abcd0000";
  panel.session.resume_id = null;
  correction = { ok: true, parts: ["Second agent."] };
  snapshot = await rpc.get("panel")!({ ...target, agentId: focused }) as typeof snapshot;
  await display();
  expect(text()).not.toContain(note);
  expect(text()).toContain("Second agent.");
  await press("Put in composer");
  expect(composer.insertText.mock.calls).toEqual([[starter]]);
  expect(second.insertText.mock.calls).toEqual([["Second agent."]]);
  expect(posts().map(p => p.sid)).toEqual(["4a1c9e7d", "abcd0000"]);
});

it.each(["missing", "throws"])("The reader gets local times by offset when the time zone is %s", async how => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(() => {
    if (how === "throws") throw new Error("unknown zone");
    return {} as Intl.ResolvedDateTimeFormatOptions;
  });
  await open();
  expect(text()).toContain(starter);
  expect(posts("/api/correction")[0]).toMatchObject({ time_zone: "", utc_offset_minutes: 0 - new Date().getTimezoneOffset() });
});

it.each(["starter", "parts"])("The reader can copy 9,700 Unicode characters from the %s", async source => {
  const words = "🌺".repeat(9700);
  correction = source === "starter" ? { ok: true, starter: words, parts: ["Fallback."] } :
    { ok: true, starter: "   ", parts: [words] };
  await open();
  expect(text().includes(words)).toBe(true);
  await press("Copy");
  expect(clipboard.mock.calls[0][0] === words).toBe(true);
  expect(posts()[0].text === words).toBe(true);
});

it.each(["missing", "rejected", "wrong agent"])(
  "The reader gets a draft without false Sent when the initial timeline is %s", async problem => {
    if (problem === "rejected") refetch.mockRejectedValueOnce(new Error("offline"));
    else refetch.mockResolvedValueOnce(problem === "missing" ? undefined : { ...tail(1), agentId: "other" });
    refetch.mockResolvedValue({ ...tail(21), entries: [row("user_message", 21)] });
    await open();
    await press("Put in composer");
    expect(text()).toContain(note);
    expect(composer.insertText).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
    expect(refetch).toHaveBeenCalledOnce();
  });

it("The reader sees Sent for the first message on an empty timeline", async () => {
  refetch.mockResolvedValueOnce({ ...tail(0), endCursor: null })
    .mockResolvedValue({ ...tail(1), entries: [row("user_message", 1)] });
  await open();
  await press("Put in composer");
  expect(text()).toContain(sent);
  expect(refetch).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { epoch: "a", seq: 0 } }));
});

it("The reader sees Sent after a rejected poll and an empty page", async () => {
  refetch.mockResolvedValueOnce(tail()).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...tail(), endCursor: null })
    .mockResolvedValue({ ...tail(21), entries: [row("user_message", 21)] });
  await open();
  vi.useFakeTimers();
  await press("Put in composer");
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(text()).toContain(sent);
  expect(refetch).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { epoch: "a", seq: 20 } }));
});

it("The reader can reopen Explorer after an assistant reply and again after Sent without another preview", async () => {
  refetch.mockResolvedValueOnce(tail()).mockResolvedValueOnce({ ...tail(21), entries: [row("assistant_message", 21)] });
  await open("codex", true);
  await press("Put in composer");
  expect(text()).toContain(note);
  expect(posts("/api/correction")).toHaveLength(1);
  async function reopen() {
    visible = false;
    await display(true);
    visible = true;
    await display(true);
  }
  refetch.mockResolvedValueOnce({ ...tail(22), entries: [row("user_message", 22)] });
  await reopen();
  expect(refetch).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { epoch: "a", seq: 21 } }));
  expect(text()).toContain(sent);
  const finished = refetch.mock.calls.length;
  await reopen();
  expect(text()).toContain(sent);
  expect(refetch).toHaveBeenCalledTimes(finished);
  expect(posts("/api/correction")).toHaveLength(1);
});

it("The reader can close Explorer during a rejected poll without starting a new timer", async () => {
  let reject!: (error: Error) => void;
  refetch.mockResolvedValueOnce(tail()).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  await open();
  vi.useFakeTimers();
  await press("Put in composer");
  visible = false;
  await display();
  reject(new Error("offline"));
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(refetch).toHaveBeenCalledTimes(2);
});

it("The reader keeps the new job when an earlier preview comes back stale", async () => {
  let finish!: (result: object) => void;
  rpc.set("correction", () => new Promise(done => { finish = done; }));
  await open();
  act(() => push({ ...snapshot, panel: { ...panel, reading_job: examples[1].body.reading_job } }));
  finish({ state: "out-of-date" });
  await settle();
  expect(button("Cancel").disabled).toBe(false);
  expect(text()).not.toContain(refusal);
  expect(watchStarted).toHaveBeenCalledOnce();
});

it("The reader can still start a new check when the old one is out of date", async () => {
  const answer = fake.answer;
  fake.answer = path => path === "/api/reading"
    ? { status: 202, body: { ok: true, job: examples[1].body.reading_job } } : answer(path);
  await open();
  markStale("work");
  act(() => push({ ...snapshot, panel }));
  await press("Check progress again");
  expect(posts("/api/reading")).toHaveLength(1);
  expect(button("Cancel").disabled).toBe(false);
});

it.each(["claude", "codex"])("The reader can preview and copy from an earlier %s check after new work", async provider => {
  await open(provider, false, false);
  markStale("work");
  panel.drift_view.unsettled = false;
  panel.drift_view.departures = ["goal"];
  panel.drift_view.lines = [{ key: "goal", state: "departs", clause: "Keep the API" }];
  await pollPanel();
  expect(text()).toMatch(/Out of date.*From the earlier check.*Keep the API.*Steer back/);
  expect(text()).toContain(starter);
  await press("Copy");
  expect(clipboard).toHaveBeenCalledWith(starter);
  expect(posts()).toHaveLength(1);
});

const invalidReadings = ["missing reading", "malformed", "withheld", "refused", "inaccurate"] as const;

function invalidateReading(state: typeof invalidReadings[number]) {
  switch (state) {
    case "missing reading": panel.drift_view.reading = false; break;
    case "malformed": panel.drift_view.malformed = "invalid"; break;
    case "withheld": panel.drift_view.latest_check_withheld = true; break;
    case "refused": panel.session.annotation_reading_refused = true; break;
    case "inaccurate": panel.session.annotation_not_accurate = true; break;
  }
}

for (const age of ["current", "earlier"]) {
  for (const label of ["Copy", "Put in composer"]) {
    it.each(invalidReadings)(
      `The reader cannot use ${label} when the ${age} check becomes invalid before the next poll (%s)`, async state => {
        await open();
        if (age === "earlier") markStale("work");
        invalidateReading(state);
        await press(label);
        expect(posts()).toHaveLength(0);
        expect(clipboard).not.toHaveBeenCalled();
        expect(composer.insertText).not.toHaveBeenCalled();
        expect(watchStarted).toHaveBeenCalledTimes(2);
        await pollPanel();
        if (age === "earlier") expect(text()).toContain("Out of date");
        expect(text()).not.toContain("Steer back");
      });
  }
}

it.each(invalidReadings)("The reader gets no preview when the current check becomes invalid (%s)", async state => {
  const preview = rpc.get("correction")!;
  rpc.set("correction", input => {
    invalidateReading(state);
    return preview(input);
  });
  await open();
  expect(posts("/api/correction")).toHaveLength(0);
  expect(text()).not.toContain(starter);
  expect(watchStarted).toHaveBeenCalledTimes(2);
});

it("The reader keeps the suggestion when new work arrives between preview and Copy", async () => {
  await open();
  markStale("work");
  await pollPanel();
  expect(text()).toMatch(/From the earlier check.*Steer back/);
  expect(posts("/api/correction")).toHaveLength(1);
  await press("Copy");
  expect(clipboard).toHaveBeenCalledWith(starter);
});

it("The reader keeps the earlier level without a steering preview for an unsettled message", async () => {
  await open();
  markStale("unsettled");
  panel.drift_view.earlier_level = { level: "high", read_at: Date.now() / 1000 };
  await pollPanel();
  expect(watchStarted).toHaveBeenCalledOnce();
  expect(text()).toContain("Earlier level: Off course");
  expect(text()).toContain("Settle your message first.");
  expect(text()).not.toMatch(/Steer back|Check progress again/);
});

it("The reader gets Refresh without Check progress again after an earlier suggestion is refused", async () => {
  await open();
  markStale("work");
  await pollPanel();
  registered = { ok: false, registered: false };
  await press("Copy");
  expect(text()).toContain(refusal);
  expect(button("Refresh").disabled).toBe(false);
  expect(text()).not.toContain("Check progress again");
});

it.each(["Check progress", "Check progress again"])("The reader needs a fresh %s press after a provider change", async label => {
  await open("claude", false, false);
  if (label === "Check progress") {
    panel = structuredClone(examples[2].body);
    snapshot = await rpc.get("panel")!(target) as typeof snapshot;
    await display();
  }
  await press("What is sent");
  const held = control(label);
  const route = panel.reading_route!;
  panel.reading_route = { ...examples[route.provider === "claude" ? 2 : 1].body.reading_route, harness: route.harness };
  await pollPanel();
  if (held === control(label)) await press(label);
  expect(posts("/api/reading")).toEqual([]);
  expect(control(label) === held).toBe(false);
  await press(label);
  expect(posts("/api/reading").map(post => post.provider)).toEqual([panel.reading_route!.provider]);
});

it.each(["key", "clause", "subject", "result", "summary", "citation id"])("The reader gets fresh controls and a new preview when a departure changes %s", async field => {
  await open();
  const fact = { fact_id: "fact", subject: "check", result: "passed", type: "tool_result", summary: "npm test" };
  panel.citations = [fact];
  const line = panel.drift_view.lines![0];
  line.cites = ["fact"];
  await pollPanel();
  await press("What is sent");
  const labels = ["Check progress again", "Copy", "Put in composer"];
  const held = labels.map(control);
  correction = { ok: true, parts: ["Use the new rule."] };
  if (field === "key") {
    line.key = "replacement";
    panel.drift_view.departures = ["replacement"];
  } else if (field === "citation id") {
    fact.fact_id = "other";
    line.cites = ["other"];
  } else if (field === "subject") fact.subject = "command";
  else if (field === "result") fact.result = "failed";
  else if (field === "summary") fact.summary = "make check";
  else line.clause = "Keep the new API";
  await pollPanel();
  if (control(labels[0]) === held[0]) await press(labels[0]);
  expect(posts("/api/reading")).toEqual([]);
  expect(clipboard).not.toHaveBeenCalled();
  expect(composer.insertText).not.toHaveBeenCalled();
  expect(text()).toContain("Use the new rule.");
  labels.forEach((label, i) => expect(control(label) === held[i]).toBe(false));
  expect(posts("/api/correction")).toHaveLength(3);
  expect(posts()).toEqual([]);
});

for (const harness of ["claude", "codex"]) {
  for (const label of ["Copy", "Put in composer"]) {
    it.each(["replacement", "empty key"])(`The reader cannot use ${label} when the ${harness} departure changes (%s)`, async change => {
      await open(harness);
      const key = change === "replacement" ? "goal" : "";
      panel.drift_view.departures = [key];
      panel.drift_view.lines = [{ key, state: "departs", clause: "A different task" }];
      await press(label);
      expect(posts()).toEqual([]);
      expect(clipboard).not.toHaveBeenCalled();
      expect(composer.insertText).not.toHaveBeenCalled();
      expect(button("Refresh").disabled).toBe(false);
    });
    it.each([{ keys: [] }, { keys: ["missing"] }, { keys: ["missing"], earlier: true }])(
      `The reader cannot use ${label} after ${harness} loses the matching departure (%j)`, async ({ keys, earlier }) => {
        await open(harness);
        if (earlier) markStale("work");
        panel.drift_view.departures = keys;
        await press(label);
        expect(posts()).toEqual([]);
        expect(clipboard).not.toHaveBeenCalled();
        expect(composer.insertText).not.toHaveBeenCalled();
      });
  }
}

it.each(["departure keys", "revision", "check time"])("The reader needs a fresh check press after a change to %s without a preview", async field => {
  await open("claude", false, false);
  const held = control("Check progress again");
  if (field === "revision") panel.session.annotation_revision = panel.revision_read = panel.drift_view.revision = 2;
  else if (field === "check time") panel.checked_at! += 600;
  else panel.drift_view.departures = ["unmatched"];
  await pollPanel();
  if (control("Check progress again") === held) await press("Check progress again");
  expect(posts("/api/reading")).toEqual([]);
  expect(control("Check progress again") === held).toBe(false);
});

it.each(["removed", "replaced", "provider", "session"])("The reader cannot start a check before the watch reports a change (%s)", async change => {
  await open();
  await press("What is sent");
  if (change === "removed") panel.drift_view.departures = [];
  if (change === "replaced") panel.drift_view.lines![0].clause = "A different task";
  if (change === "provider") panel.reading_route = { ...examples[2].body.reading_route, harness: "claude" };
  if (change === "session") panel.session.resume_id = panel.session.resume_id!.slice(0, -1) + "2";
  await press("Check progress again");
  expect(posts("/api/reading")).toEqual([]);
});

it("The reader cannot preview a replacement departure before the watch arrives", async () => {
  await open();
  panel.drift_view.lines![0].clause = "A different task";
  const result = await rpc.get("correction")!({ ...target, binding: snapshot.binding,
    evidence: departureEvidence(snapshot.panel), revision: 1, checked_at: panel.checked_at,
    time_zone: "UTC", utc_offset_minutes: 0 });
  expect(result).toEqual({ state: "out-of-date" });
  expect(posts("/api/correction")).toHaveLength(1);
});
