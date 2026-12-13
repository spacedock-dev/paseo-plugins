// 0.1.0 is anonymous only: one switch (shared/features.ts) hides pairing and deciding everywhere they reach
// a person or an agent, and reading, commenting and publishing work as before. Each case runs with the
// switch as shipped (off) and, where it shows the test can see the thing hidden, with it on.
// Demo hosts, demo share ids and fake credentials only.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DECIDING, PAIRING } from "../shared/features";
import { MOCK_ORIGIN as DEMO_ORIGIN, MockReview } from "./mock-review";
import { enterAnswer, json, mockFetch, roomCookie, tempState, writeCredential } from "./helpers";
import { READ_FAILURES } from "../server/card-tool";

// ------------------------------------------------------------------ host stand-ins
// Components are called as plain functions; hooks answer from what each test sets here.
const host = vi.hoisted(() => ({
  rpcs: [] as string[],
  subscriptions: [] as string[],
  agentLookups: 0,
  /** What pair.overview would deliver: used as Home's pairing state once "resolved". */
  overview: null as null | { accounts: Array<{ origin: string; email: string }>; current: { sessionId: string; origin: string } | null },
  /** What Home's query returns. */
  home: { isPending: true, isError: false, data: undefined } as Record<string, unknown>,
}));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const isEmptyOverview = (v: unknown) =>
    typeof v === "object" && v !== null && "accounts" in v && "current" in v && (v as { current: unknown }).current === null;
  return {
    ...real,
    useState: (init: unknown) => {
      const value = typeof init === "function" ? (init as () => unknown)() : init;
      // Home's pair.overview state, as if the subscription had already delivered.
      return [isEmptyOverview(value) && host.overview ? host.overview : value, () => {}];
    },
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
});
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  Loading: "Loading",
  Markdown: "Markdown",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  copyText: vi.fn(),
  useToast: () => ({ show: vi.fn() }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => host.home,
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => {
    host.rpcs.push(contract.name);
    return vi.fn(async () => ({}));
  },
  useSubscription: (contract: { name: string }, _input: unknown, onEvent: (event: unknown) => void) => {
    host.subscriptions.push(contract.name);
    if (contract.name === "pair.overview" && host.overview) onEvent(host.overview);
    return { status: "open" };
  },
  useAgent: () => {
    host.agentLookups += 1;
    return "w1";
  },
  useWorkspaceLayout: () => ({ open: vi.fn(), get: () => ({ panes: [], tabs: [] }) }),
  useTabState: () => [undefined, vi.fn()],
  openExternalUrl: vi.fn(async () => {}),
}));

/**
 * Loads `path` in a fresh module graph with both switches set to `on` (the off and on paths of the code),
 * or with the two switches given (what ships: pairing on, deciding off).
 */
async function withSwitch<T>(on: boolean | { PAIRING: boolean; DECIDING: boolean }, path: string): Promise<T> {
  vi.resetModules();
  const flags = typeof on === "boolean" ? { PAIRING: on, DECIDING: on } : on;
  vi.doMock("../shared/features", () => flags);
  return (await import(path)) as T;
}
const SHIPPED = { PAIRING: true, DECIDING: false };

// ------------------------------------------------------------------ drawing
const look = {
  theme: { colors: new Proxy({}, { get: () => "#000000" }) },
  brand: new Proxy({}, { get: () => "#000000" }),
} as never;

interface Drawn {
  texts: string[];
  buttons: string[];
  /** Names of components the tree holds but these tests do not draw (PairBlock: it subscribes). */
  held: string[];
}

/** Draws a tree to its strings and Button labels, calling every function component except Button and PairBlock. */
function draw(node: ReactNode): Drawn {
  const out: Drawn = { texts: [], buttons: [], held: [] };
  const walk = (n: ReactNode): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    // The pill's dot ("● ") is decoration, not words.
    if (typeof n === "string" || typeof n === "number") return void (String(n).trim() !== "●" && out.texts.push(String(n)));
    if (!isValidElement(n)) return;
    const el = n as ReactElement<{ label?: string; children?: ReactNode }>;
    if (typeof el.type === "function") {
      const name = el.type.name;
      if (name === "Button") return void out.buttons.push(String(el.props.label));
      if (name === "PairBlock") return void out.held.push(name);
      return walk((el.type as (p: unknown) => ReactNode)(el.props));
    }
    walk(el.props.children);
  };
  walk(node);
  return out;
}

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
  host.rpcs = [];
  host.subscriptions = [];
  host.agentLookups = 0;
  host.overview = null;
  host.home = { isPending: true, isError: false, data: undefined };
});
afterEach(async () => {
  vi.doUnmock("../shared/features");
  await state.cleanup();
});

it("ships with pairing on and deciding off", () => {
  expect(PAIRING).toBe(true);
  expect(DECIDING).toBe(false);
});

// ------------------------------------------------------------------ case 1: Home
const PUBLIC = "https://review.spacedock.md";
const CUSTOM = "https://relay.example.test";
const CUSTOM_2 = "https://review.example";
const EMAILS = [
  { origin: PUBLIC, email: "demo@example.com" },
  { origin: CUSTOM, email: "custom@example.com" },
];
const LIVE = { sessionId: "pair-live", origin: PUBLIC };

type HomeModule = typeof import("../client/home-view");
const homeData = (paired: string[]) => ({ isPending: false, isError: false, data: { rows: [], paired, listError: false } });

describe("case 1: Home shows no pairing", () => {
  const credentials: Array<[string, string[]]> = [
    ["none", []],
    ["the default origin", [PUBLIC]],
    ["custom origins only", [CUSTOM]],
    ["several origins", [PUBLIC, CUSTOM, CUSTOM_2]],
  ];
  // Home before and after its query answers, and before and after pair.overview delivers (with emails
  // known and a pairing already live), in every combination.
  const overviews = [null, { accounts: [], current: null }, { accounts: EMAILS, current: LIVE }];

  it.each(credentials)("with %s: no button, no live block, no start, no email in the account line", async (_, paired) => {
    const { HomeView } = await withSwitch<HomeModule>(false, "../client/home-view");
    for (const overview of overviews) {
      for (const home of [{ isPending: true, isError: false, data: undefined }, homeData(paired)]) {
        host.overview = overview;
        host.home = home;
        const drawn = draw(HomeView({ look, compact: false, onOpen: vi.fn() }));
        expect(drawn.buttons).not.toContain("Pair this computer");
        expect(drawn.held).not.toContain("PairBlock");
        expect(drawn.texts).toContain("This computer");
        expect(drawn.texts.join("\n")).not.toMatch(/@|paired with|not paired/);
      }
    }
    // Home never asked to start pairing or followed pair.overview.
    expect(host.rpcs.filter((name) => name.startsWith("pair."))).toEqual([]);
    expect(host.subscriptions.filter((name) => name.startsWith("pair."))).toEqual([]);
  });

  it("control: with the switch on, the same Home shows the button, the live block and the email", async () => {
    const { HomeView } = await withSwitch<HomeModule>(true, "../client/home-view");
    host.home = homeData([CUSTOM]);
    expect(draw(HomeView({ look, compact: false, onOpen: vi.fn() })).buttons).toContain("Pair this computer");
    host.overview = { accounts: EMAILS, current: LIVE };
    const drawn = draw(HomeView({ look, compact: false, onOpen: vi.fn() }));
    expect(drawn.held).toContain("PairBlock");
    expect(drawn.texts.join("\n")).toMatch(/custom@example\.com/);
    expect(host.subscriptions).toContain("pair.overview");
  });

  it("the account line reads This computer without pairing, whatever is paired", async () => {
    const { accountLine } = await withSwitch<HomeModule>(false, "../client/home-view");
    for (const [, paired] of credentials) expect(accountLine(paired, null)).toBe("This computer");
    expect(accountLine(undefined, null)).toBe("This computer");
  });
});

// ------------------------------------------------------------------ case 2: review panel
type PanelModule = typeof import("../client/review-panel");
type DecideModule = typeof import("../client/decide");
const SHARE = `${PUBLIC}/r/share_ONE`;
const snapshotOf = (decideUrl: string | null, decision: string | null = null) =>
  ({
    shareUrl: SHARE,
    decideUrl,
    decision: decision ? { decision, reason: "Looks right", at: "2026-12-01T10:00:00Z" } : null,
  }) as never;

describe("case 2: the review panel shows no Decide control", () => {
  const targets: Array<[string, string | null]> = [
    ["an owner with the exact #decide target", `${SHARE}#decide`],
    ["a reader (null)", null],
    ["a malformed target", "not a url#decide"],
    ["a preselected choice", `${SHARE}#decide=approve`],
    ["another origin", "https://elsewhere.example/r/share_ONE#decide"],
    ["another review", `${PUBLIC}/r/share_TWO#decide`],
  ];

  it.each(targets)("for %s: neither the button nor the reader notice, at any draw", async (_, decideUrl) => {
    const { DecisionRow } = await withSwitch<PanelModule>(false, "../client/review-panel");
    const { DECIDE_LABEL, READER_NOTICE } = await import("../client/decide");
    const open = vi.fn();
    // First paint, a cached reopen, a manual refresh (same snapshot again), and a switch between owner
    // and reader: each draw is checked, so nothing shows even briefly.
    const draws = [snapshotOf(decideUrl), snapshotOf(decideUrl), snapshotOf(`${SHARE}#decide`), snapshotOf(null), snapshotOf(decideUrl)];
    for (const snapshot of draws) {
      const drawn = draw(DecisionRow({ look, snapshot, open }));
      expect(drawn.buttons).not.toContain(DECIDE_LABEL);
      expect(drawn.texts).not.toContain(READER_NOTICE);
      expect(drawn.texts).toEqual(["Open · awaiting the owner's decision"]);
    }
    expect(open).not.toHaveBeenCalled();
  });

  it("as shipped (pairing on), the owner still gets no Decide button", async () => {
    const { DecisionRow } = await withSwitch<PanelModule>(SHIPPED, "../client/review-panel");
    const { DECIDE_LABEL } = await import("../client/decide");
    const drawn = draw(DecisionRow({ look, snapshot: snapshotOf(`${SHARE}#decide`), open: vi.fn() }));
    expect(drawn.buttons).not.toContain(DECIDE_LABEL);
  });

  it("keeps the decision pill exactly as with deciding on", async () => {
    const off = await withSwitch<PanelModule>(false, "../client/review-panel");
    const on = await withSwitch<PanelModule>(true, "../client/review-panel");
    const { DECIDE_LABEL } = await withSwitch<DecideModule>(true, "../client/decide");
    for (const decision of [null, "approve", "revise", "hold", "something-new"]) {
      const snapshot = snapshotOf(`${SHARE}#decide`, decision);
      const shownOff = draw(off.DecisionRow({ look, snapshot, open: vi.fn() }));
      const shownOn = draw(on.DecisionRow({ look, snapshot, open: vi.fn() }));
      // On, the owner also gets the button; the pill's words are the same either way.
      expect(shownOn.buttons).toEqual([DECIDE_LABEL]);
      expect(shownOff.buttons).toEqual([]);
      expect(shownOff.texts).toEqual(shownOn.texts);
    }
    expect(draw(off.DecisionRow({ look, snapshot: snapshotOf(null, "approve"), open: vi.fn() })).texts).toEqual([
      "Decided · Approve",
    ]);
  });
});

// ------------------------------------------------------------------ server: agents and direct clients
type Handler = (input: unknown, context: unknown) => unknown;
/** A Paseo daemon stand-in: keeps what the plugin registers and calls it by name. */
function fakeServer() {
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const server = {
    handle: (contract: { name: string }, handler: Handler) => handlers.set(contract.name, handler),
    addHook: (name: string, hook: (...args: unknown[]) => Promise<unknown>) => hooks.set(name, hook),
  };
  /** Calls `name` as a client would; a name the plugin does not answer is refused, as the host does. */
  const call = async (name: string, input: unknown) => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`no handler for ${name}`);
    const abort = new AbortController();
    try {
      return await handler(input, { push: async () => {}, signal: abort.signal });
    } finally {
      abort.abort();
    }
  };
  const toolsOnOpen = async () => {
    const opened = (await hooks.get("agent.open.before")!({ request: { tools: [], env: {}, mcpServers: {} } })) as {
      tools: Array<{ name: string }>;
    };
    return opened.tools.map((tool) => tool.name);
  };
  return { server, handlers, hooks, call, toolsOnOpen };
}
type ServerModule = typeof import("../index.server");
const PAIR_NAMES = ["pair.start", "pair.watch", "pair.overview", "pair.cancel", "pair.check", "pair.again"];

describe("case 3: with pairing off, agents get no pairing tool, and direct pair calls start nothing", () => {
  it("fresh, reopened and reloaded agents get spacedock_review_show and spacedock_review_read and nothing about pairing", async () => {
    for (let reload = 0; reload < 2; reload += 1) {
      const { default: contribute } = await withSwitch<ServerModule>(false, "../index.server");
      const daemon = fakeServer();
      const dispose = contribute(daemon.server as never);
      for (let open = 0; open < 3; open += 1) expect(await daemon.toolsOnOpen()).toEqual(["spacedock_review_show", "spacedock_review_read"]);
      dispose();
    }
  });

  it("control: with the switch on, agents get spacedock_review_pair and the daemon answers pair.*", async () => {
    const { default: contribute } = await withSwitch<ServerModule>(true, "../index.server");
    const daemon = fakeServer();
    const dispose = contribute(daemon.server as never);
    expect(await daemon.toolsOnOpen()).toEqual(["spacedock_review_show", "spacedock_review_read", "spacedock_review_pair"]);
    expect(PAIR_NAMES.every((name) => daemon.handlers.has(name))).toBe(true);
    dispose();
  });

  it("start, watch, overview, cancel, check and again, with live, ended and stale ids, send nothing", async () => {
    const mock = new MockReview();
    await mock.start();
    const { default: contribute } = await withSwitch<ServerModule>(false, "../index.server");
    const { pairSessions } = await import("../server/pair");
    const daemon = fakeServer();
    const dispose = contribute(daemon.server as never);
    expect(PAIR_NAMES.filter((name) => daemon.handlers.has(name))).toEqual([]);

    // A live session id, as one left from before would look; the daemon itself started it, not a client.
    const live = await pairSessions.start(DEMO_ORIGIN);
    const watching = new AbortController();
    pairSessions.watch(live.sessionId, DEMO_ORIGIN, () => {}, watching.signal);
    await vi.waitFor(() => expect(mock.calls("POST /api/pair/intent")).toHaveLength(1));
    const sentBefore = () => mock.requests.length;
    let own = sentBefore();
    const tryAll = async (sessionId: string) => {
      const inputs: Record<string, unknown> = {
        "pair.start": { origin: DEMO_ORIGIN },
        "pair.watch": { sessionId, origin: DEMO_ORIGIN },
        "pair.overview": {},
        "pair.cancel": { sessionId },
        "pair.check": { sessionId },
        "pair.again": { sessionId },
      };
      for (const name of PAIR_NAMES) await expect(daemon.call(name, inputs[name])).rejects.toThrow(`no handler for ${name}`);
    };
    await tryAll(live.sessionId);
    expect(mock.requests.length).toBe(own);
    await pairSessions.cancel(live.sessionId);
    own = sentBefore();
    await tryAll(live.sessionId); // now ended
    await tryAll("pair-stale-0000");
    watching.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Only the daemon's own start and cancel sent anything; no client call added a request.
    expect(mock.requests.length).toBe(own);
    expect(mock.calls("POST /api/pair/intent")).toHaveLength(1);
    dispose();
    vi.unstubAllGlobals();
    await mock.stop();
  });
});

// ------------------------------------------------------------------ case 4: timeline
type ClientModule = typeof import("../index.client");
/** A Paseo app stand-in: keeps the renderers, transformers and slash commands the plugin adds. */
function fakeClient() {
  const renderers = new Map<string, { Component: (props: unknown) => unknown }>();
  const transformers: Array<{ transform(input: unknown): unknown }> = [];
  const commands: Array<{ onSubmit(input: unknown): Promise<unknown> }> = [];
  const subscriptions: string[] = [];
  const client = {
    addWorkspacePanel: vi.fn(),
    addTimelineTransformer: (t: { transform(input: unknown): unknown }) => transformers.push(t),
    addTimelineRenderer: (r: { kind: string; Component: (props: unknown) => unknown }) => renderers.set(r.kind, r),
    addSlashCommand: (c: { onSubmit(input: unknown): Promise<unknown> }) => commands.push(c),
    addHeaderButton: () => ({ update: vi.fn(), remove: vi.fn() }),
    subscribe: (contract: { name: string }, _input: unknown, onEvent: (event: { paired: string[] }) => void) => {
      subscriptions.push(contract.name);
      onEvent({ paired: [] });
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
    paseo: {
      workspaces: {
        list: async () => ({
          entries: [],
          pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
          subscription: { release: async () => {} },
        }),
        subscribe: () => () => {},
      },
    },
  };
  return { client, renderers, transformers, commands, subscriptions };
}

describe("case 4: stored pairing cards draw nothing and follow no session", () => {
  const rows = [
    { sessionId: "pair-live", origin: PUBLIC },
    { sessionId: "pair-ended", origin: PUBLIC },
    { sessionId: "pair-untracked", origin: CUSTOM },
  ];

  it("live, ended and untracked rows, before and after a restart", async () => {
    for (let restart = 0; restart < 2; restart += 1) {
      const { default: contribute } = await withSwitch<ClientModule>(false, "../index.client");
      const app = fakeClient();
      const stop = contribute(app.client as never);
      const pairRenderer = app.renderers.get("spacedock-review-pair");
      expect(pairRenderer).toBeDefined();
      for (const data of rows) {
        const item = { type: "plugin", id: `pair-${data.sessionId}`, kind: "spacedock-review-pair", version: 1, data };
        expect(pairRenderer!.Component({ agentId: "a1", item, theme: { colors: {} }, layout: { compact: false } })).toBeNull();
      }
      // Nothing subscribed, nothing called, no agent looked up; the app subscribed only to the origins watch.
      expect(host.subscriptions).toEqual([]);
      expect(host.rpcs).toEqual([]);
      expect(host.agentLookups).toBe(0);
      expect(app.subscriptions).toEqual(["review.origins.watch"]);
      // The neighbouring cards keep their renderers.
      expect(app.renderers.get("spacedock-review-card")?.Component.name).toBe("ReviewCard");
      expect(app.renderers.get("review-message")?.Component.name).toBe("ReviewMessage");
      stop();
    }
  });

  it("control: with the switch on, the row gets the live pairing card", async () => {
    const { default: contribute } = await withSwitch<ClientModule>(true, "../index.client");
    const app = fakeClient();
    const stop = contribute(app.client as never);
    expect(app.renderers.get("spacedock-review-pair")?.Component.name).toBe("PairCard");
    stop();
  });
});

// ------------------------------------------------------------------ case 5: documents
describe("case 5: OVERVIEW and BRIEFING describe what ships", () => {
  const doc = (name: string) => readFile(join(__dirname, "..", name), "utf8");

  it("say pairing ships and rr is not needed, and promise no deciding while that switch is off", async () => {
    expect(PAIRING).toBe(true);
    expect(DECIDING).toBe(false);
    const overview = await doc("OVERVIEW.md");
    const briefing = await doc("BRIEFING.md");
    expect(overview).toMatch(/\*\*No `rr` needed\.\*\*/);
    expect(briefing).toMatch(/no `rr` command is needed/);
    // The tool list names the pairing tool; nothing says publishing runs or needs the rr command.
    const toolLine = overview.split("\n").find((line) => line.startsWith("- the `spacedock_review_show` tool"));
    expect(toolLine).toMatch(/`spacedock_review_pair` tool \(see Pairing\)/);
    for (const text of [overview, briefing]) {
      expect(text).not.toMatch(/runs `rr publish`/);
      expect(text).not.toMatch(/Publishing needs the `rr` command/);
      // Nothing tells the person to press a Decide button.
      expect(text).not.toMatch(/the view shows one button, \*\*Decide on the page\*\*/);
      expect(text).not.toMatch(/UI -\. Decide on the page/);
    }
  });
});

// ------------------------------------------------------------------ case 6: anonymous regression
const CUSTOM_SHARE = `${CUSTOM}/r/abc123`;
const REFUSAL_OF = (host: string) =>
  `${host} is not a Spacedock Review service this computer knows. ` +
  "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.";
/** What the panel's review.open says for such a link: the fixed unknown-server text, as spacedock_review_read does. */
const PANEL_REFUSAL = READ_FAILURES["unknown-server"];
const LOOKALIKES = ["https://review.spacedock.md.evil.example/r/abc123", "https://www.reddit.com/r/programming"];
const entered = (overrides?: Record<string, unknown>, cookie = "cookie-1") =>
  json(enterAnswer(overrides), { cookies: [roomCookie(cookie)] });

describe("case 6: reading, commenting and publishing work as before, with the switch off", () => {
  async function daemon() {
    const { default: contribute } = await withSwitch<ServerModule>(false, "../index.server");
    const d = fakeServer();
    const dispose = contribute(d.server as never);
    return { ...d, dispose };
  }

  it("opens a public link with no rr, and a custom origin only while its credential exists", async () => {
    const d = await daemon();
    const calls = mockFetch(() => entered());
    await expect(d.call("review.open", { shareUrl: `${PUBLIC}/r/share_ONE` })).resolves.toMatchObject({
      shareUrl: `${PUBLIC}/r/share_ONE`,
    });
    // Before the credential: refused before any request.
    const before = calls.length;
    expect(await d.call("review.origins", {})).toEqual({ paired: [] });
    await expect(d.call("review.open", { shareUrl: CUSTOM_SHARE })).rejects.toThrow(PANEL_REFUSAL);
    expect(calls).toHaveLength(before);
    // After rr here pairs with it (in a terminal): it opens.
    await writeCredential(state.dir, CUSTOM);
    expect(await d.call("review.origins", {})).toEqual({ paired: [CUSTOM] });
    await expect(d.call("review.open", { shareUrl: CUSTOM_SHARE })).resolves.toMatchObject({ shareUrl: CUSTOM_SHARE });
    // After the credential goes: refused again.
    await rm(join(state.dir, "subspace", "relay", `${encodeURIComponent(CUSTOM)}.json`));
    await expect(d.call("review.open", { shareUrl: CUSTOM_SHARE })).rejects.toThrow(PANEL_REFUSAL);
    d.dispose();
  });

  it("refuses lookalikes with the same words, in chat and through /review", async () => {
    const d = await daemon();
    const calls = mockFetch(() => entered());
    const { default: contribute } = await withSwitch<ClientModule>(false, "../index.client");
    const app = fakeClient();
    const stop = contribute(app.client as never);
    for (const link of LOOKALIKES) {
      const text = `Please look at ${link}`;
      expect(app.transformers[0].transform({ item: { type: "assistant_message", text }, phase: "complete" })).toBeUndefined();
      expect(
        app.transformers[1].transform({ item: { type: "user_message", text, messageId: "m1" }, phase: "complete" }),
      ).toBeUndefined();
      const open = vi.fn();
      await expect(
        app.commands[0].onSubmit({
          args: link,
          rpc: async (contract: { name: string }) => d.call(contract.name, {}),
          workspace: { id: "w1", directory: state.dir },
          workspaceLayout: { open, get: () => ({ panes: [], tabs: [] }) },
        }),
      ).rejects.toThrow(REFUSAL_OF(new URL(link).host));
      expect(open).not.toHaveBeenCalled();
      await expect(d.call("review.open", { shareUrl: link })).rejects.toThrow(PANEL_REFUSAL);
    }
    expect(calls).toHaveLength(0);
    // A public link still gets its card in chat.
    const good = `Please look at ${PUBLIC}/r/share_ONE`;
    expect(app.transformers[0].transform({ item: { type: "assistant_message", text: good }, phase: "complete" })).toBeDefined();
    stop();
    d.dispose();
  });

  it("a fresh guest comments, is resumed on refresh and reopen, and a renamed reviewer comments as the new name", async () => {
    const d = await daemon();
    const share = `${PUBLIC}/r/share_ONE`;
    const calls = mockFetch((call) => {
      const action = (call.body as { action?: string } | undefined)?.action;
      if (action === "enter") return entered();
      if (action === "reviewer") return json({ reviewer: { displayName: "Ada" } });
      return json({ resultId: `result:${calls.length}` });
    });
    const first = (await d.call("review.open", { shareUrl: share })) as { briefingId: string };
    expect(calls[0].headers.cookie).toBeUndefined(); // a fresh guest
    const comment = { shareUrl: share, briefingId: first.briefingId, quote: "Do it.", body: "Why?", name: "" };
    await expect(d.call("review.comment", comment)).resolves.toMatchObject({ as: "Quiet Otter" });
    // Refresh, then reopen: the same Room session is sent back.
    await d.call("review.open", { shareUrl: share });
    await d.call("review.open", { shareUrl: share });
    const enters = calls.filter((c) => (c.body as { action?: string } | undefined)?.action === "enter");
    expect(enters.slice(1).every((c) => c.headers.cookie === "relay_room_session=cookie-1")).toBe(true);
    // Renamed.
    await expect(d.call("review.comment", { ...comment, name: "Ada" })).resolves.toMatchObject({ as: "Ada" });
    expect(calls.some((c) => (c.body as { action?: string } | undefined)?.action === "reviewer")).toBe(true);
    d.dispose();
  });

  it("refuses an empty quote, and a comment on a version that was revised before it was sent", async () => {
    const d = await daemon();
    const share = `${PUBLIC}/r/share_ONE`;
    mockFetch(() => entered({ briefingId: "briefing:newer" }));
    const comment = { shareUrl: share, briefingId: "briefing:abc123", quote: "Do it.", body: "Why?", name: "" };
    await expect(d.call("review.comment", { ...comment, quote: " " })).rejects.toThrow(
      "A comment needs a quote from the document.",
    );
    await expect(d.call("review.comment", comment)).rejects.toThrow("A newer version of this document arrived.");
    d.dispose();
  });

  it("publishes a Markdown file over the API, with no rr on this computer", async () => {
    // A local mock answers as review.spacedock.md; the fetch stub refuses every other address.
    const mock = new MockReview(PUBLIC);
    await mock.start();
    const deviceId = `dev_${"a".repeat(26)}`;
    await mkdir(join(state.dir, "subspace", "relay"), { recursive: true, mode: 0o700 });
    await writeFile(
      join(state.dir, "subspace", "relay", "https%3A%2F%2Freview.spacedock.md.json"),
      JSON.stringify({ deviceId, secret: `sec_${"b".repeat(51)}a` }),
      { mode: 0o600 },
    );
    mock.bound.set(deviceId, "demo@example.com");
    vi.stubEnv("PATH", "/nonexistent");
    // The person's file lives outside the state root, which is never published.
    const docDir = await mkdtemp(join(tmpdir(), "sdr-work-"));
    const doc = join(docDir, "plan.md");
    await writeFile(doc, "# Plan");
    const d = await daemon();
    const result = (await d.call("review.publish", { path: doc, question: "Ship it?" })) as { shareUrl: string };
    expect(result.shareUrl).toMatch(/^https:\/\/review\.spacedock\.md\/r\/[a-z2-7]{16}$/);
    expect(mock.calls("POST /api/briefing")).toHaveLength(1);
    d.dispose();
    vi.unstubAllGlobals();
    await mock.stop();
    await rm(docDir, { recursive: true, force: true });
  });
});
