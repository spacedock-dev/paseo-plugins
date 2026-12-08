// A card's review opens beside, even when the shared Review tab was moved into the center next to Home.
// The tabs below follow requests through the real pending store, as the Review panel's effects do; only
// the workspace layout is a fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <T>(fn: T) => fn,
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Markdown: "Markdown" }));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: vi.fn(async () => {}),
  useWorkspaceLayout: vi.fn(),
  useAgent: vi.fn(),
}));

const R = (name: string) => `https://review.spacedock.md/r/${name}`;
const QUALIFIED = "spacedock-review/review";

type Pending = typeof import("../client/pending");
type Open = typeof import("../client/open");
type State = import("../client/pending").TabFollow;

let pending: Pending;
let open: Open;
/** A fresh client: module state (requests, claims, shared and Home registries) starts empty. */
async function load() {
  vi.resetModules();
  pending = await import("../client/pending");
  open = await import("../client/open");
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
  await load();
});
afterEach(() => {
  vi.useRealTimers();
});

const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);

interface Tab {
  id: string;
  state: State;
  mountedAt: number;
  unregister?: () => void;
  /** Set once the tab has taken an ordinary (unnamed) request. */
  tookOrdinary?: boolean;
}

/**
 * A workspace: a fake layout (a center main pane holding the chat, side panes, a focused tab) and the
 * Review tabs mounted in it, each following requests the way the Review panel does.
 */
function workspace(id: string) {
  const panes: { id: string; kind: "main"; tabIds: string[]; activeTabId: string | null }[] = [
    { id: "center", kind: "main", tabIds: ["chat"], activeTabId: "chat" },
  ];
  const tabs: { id: string; paneId: string; panelId: string }[] = [{ id: "chat", paneId: "center", panelId: "paseo/agent" }];
  let focusedTabId: string | null = "chat";
  const mounted = new Map<string, Tab>();
  /** Called with a tab's id when Paseo opens it, before `open` returns. */
  let onOpen: (tabId: string) => void = () => {};
  let next = 1;

  const pane = (paneId: string) => {
    let found = panes.find((p) => p.id === paneId);
    if (!found) panes.push((found = { id: paneId, kind: "main", tabIds: [], activeTabId: null }));
    return found;
  };
  const place = (tabId: string, paneId: string) => {
    for (const p of panes) p.tabIds = p.tabIds.filter((t) => t !== tabId);
    pane(paneId).tabIds.push(tabId);
    const tab = tabs.find((t) => t.id === tabId)!;
    tab.paneId = paneId;
  };

  const layout = {
    get: () => ({ panes, tabs, focusedTabId, focusedPaneId: null, explorer: { visible: false } }) as never,
    open: vi.fn((target: { panelId: string }, options?: { placement?: { type: string; paneId?: string }; intent?: string }) => {
      const panelId = target.panelId.includes("/") ? target.panelId : `spacedock-review/${target.panelId}`;
      const placement = options?.placement ?? { type: "focused" };
      const paneId = placement.type === "pane" ? placement.paneId! : placement.type === "beside" ? "side" : "center";
      const existing = tabs.find((t) => t.panelId === panelId);
      if (existing && options?.intent !== "new") {
        focusedTabId = existing.id;
        return { tabId: existing.id, paneId: existing.paneId };
      }
      let tabId = `${id}-tab-${next++}`;
      while (tabs.some((t) => t.id === tabId)) tabId = `${id}-tab-${next++}`; // Paseo never reuses an open tab's id
      tabs.push({ id: tabId, paneId, panelId });
      place(tabId, paneId);
      focusedTabId = tabId;
      onOpen(tabId);
      return { tabId, paneId };
    }),
    focus: vi.fn((tabId: string) => {
      if (tabs.some((t) => t.id === tabId)) focusedTabId = tabId;
    }),
  };

  /** The panel's effects for one tab: register while shared, then follow the latest request. */
  const deliver = (tab: Tab) => {
    const requested = pending.latestRequest(id, tab.id); // read once, before the transition can claim it
    const nextState = pending.nextTabState(tab.state, requested, {
      tabId: tab.id,
      mountedAt: tab.mountedAt,
      sharedTabs: pending.sharedTabCount(id),
      claim: pending.claimRequest,
    });
    if (!nextState) return;
    if (requested?.tabId === undefined && requested?.mode === "shared") {
      tab.tookOrdinary = true;
      expect(pending.ordinaryTakenBy(tab.id)).toBe(requested.id); // the store's own delivery record agrees
    }
    const wasShared = tab.state.shared;
    tab.state = nextState;
    if (nextState.own) pending.markOwnTab(tab.id);
    if (wasShared !== nextState.shared) {
      tab.unregister?.();
      tab.unregister = nextState.shared ? pending.registerSharedTab(id, tab.id) : undefined;
    }
  };

  const ws = {
    id,
    layout,
    panes,
    tabs,
    mounted,
    set onOpen(fn: (tabId: string) => void) {
      onOpen = fn;
    },
    focused: () => focusedTabId,
    focusTab: (tabId: string) => (focusedTabId = tabId),
    /** Adds an open, not yet mounted tab of `panelId` to `paneId`. */
    addTab(tabId: string, paneId: string, panelId = QUALIFIED) {
      tabs.push({ id: tabId, paneId, panelId });
      place(tabId, paneId);
    },
    /** Adds an open tab that no visible pane lists: in a hidden Explorer, or shown over the workspace on a phone. */
    addUnlisted(tabId: string, paneId: string | null) {
      tabs.push({ id: tabId, paneId: paneId as string, panelId: QUALIFIED });
    },
    /** Shows the Explorer as a visible pane holding `tabIds`. */
    showExplorer(tabIds: string[]) {
      for (const tabId of tabIds) tabs.push({ id: tabId, paneId: "explorer", panelId: QUALIFIED });
      (panes as { id: string; kind: string; tabIds: string[]; activeTabId: string | null }[]).push({
        id: "explorer",
        kind: "explorer",
        tabIds,
        activeTabId: tabIds[0] ?? null,
      });
    },
    /** Mounts a Review tab with its persisted state (a fresh tab when none), then lets it see the latest request. */
    mount(tabId: string, state: State = { history: [], shared: true, seen: 0 }) {
      const tab: Tab = { id: tabId, state, mountedAt: Date.now() };
      if (state.own) pending.markOwnTab(tabId);
      if (state.shared) tab.unregister = pending.registerSharedTab(id, tabId);
      mounted.set(tabId, tab);
      deliver(tab);
      return tab;
    },
    /** Lets every mounted tab see the latest request, in the given order (all, in mount order, by default). */
    deliver(order: string[] = [...mounted.keys()]) {
      for (const tabId of order) deliver(mounted.get(tabId)!);
    },
    move: (tabId: string, paneId: string) => place(tabId, paneId),
    close(tabId: string) {
      mounted.get(tabId)?.unregister?.();
      mounted.delete(tabId);
      tabs.splice(tabs.findIndex((t) => t.id === tabId), 1);
      for (const p of panes) p.tabIds = p.tabIds.filter((t) => t !== tabId);
    },
    shows: (tabId: string) => mounted.get(tabId)?.state.history.at(-1),
    history: (tabId: string) => mounted.get(tabId)?.state.history,
    /** Every mounted tab's history, to see which tabs changed. */
    snapshot: () => Object.fromEntries([...mounted].map(([tabId, tab]) => [tabId, [...tab.state.history]])),
    /** Opens Home with the header button and mounts its tab. */
    home() {
      open.openHome(layout, id);
      const homeId = tabs.at(-1)!.id;
      ws.mount(homeId);
      return homeId;
    },
    /** A card is pressed: opens `shareUrl`, then every mounted tab sees the request. */
    card(shareUrl: string) {
      open.openReviewBeside(layout, id, shareUrl);
      ws.deliver();
    },
  };
  return ws;
}

/** With no Home tab: a card opens the side Review tab, which mounts and takes the review. */
function sharedTabBeside(ws: ReturnType<typeof workspace>, shareUrl: string) {
  ws.card(shareUrl);
  const tabId = ws.tabs.find((t) => t.panelId === QUALIFIED)!.id;
  if (!ws.mounted.has(tabId)) ws.mount(tabId);
  return tabId;
}

describe("no Home tab: a card opens the review in the side pane as before", () => {
  it("in an empty layout, reveals a Review tab beside; the tab that mounts takes the review", () => {
    const ws = workspace("w1-empty");
    ws.card(R("a"));
    expect(ws.layout.open).toHaveBeenCalledWith({ panelId: "review" }, { placement: { type: "beside" } });
    expect(ws.layout.focus).not.toHaveBeenCalled();
    expect(pending.latestRequest(ws.id)).toMatchObject({ shareUrl: R("a"), mode: "shared" });
    expect(pending.latestRequest(ws.id)?.tabId).toBeUndefined();
    const side = ws.tabs.at(-1)!.id;
    tick(5);
    ws.mount(side); // mounted after the request
    expect(ws.shows(side)).toBe(R("a"));
    expect(pending.isSharedTab(side)).toBe(true);
  });

  for (const paneId of ["side", "center"]) {
    it(`with the shared tab in the ${paneId} pane, the shared tab takes it and a reader does not`, () => {
      const ws = workspace(`w1-${paneId}`);
      const shared = sharedTabBeside(ws, R("first"));
      ws.move(shared, paneId);
      ws.addTab("reader", "side");
      ws.mount("reader", { history: [R("reading")], shared: false, seen: 0 }); // mounted before the request
      tick(10);
      ws.card(R("b"));
      expect(ws.layout.open).toHaveBeenLastCalledWith({ panelId: "review" }, { placement: { type: "beside" } });
      expect(ws.history(shared)).toEqual([R("first"), R("b")]);
      expect(ws.history("reader")).toEqual([R("reading")]);
    });
  }

  it("with only side-by-side readers and no shared tab, the request is the ordinary one as before", () => {
    const ws = workspace("w1-readers");
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("reading")], shared: false, seen: 0 });
    expect(pending.sharedTabCount(ws.id)).toBe(0);
    ws.card(R("c"));
    expect(ws.layout.open).toHaveBeenCalledWith({ panelId: "review" }, { placement: { type: "beside" } });
    expect(pending.latestRequest(ws.id)?.tabId).toBeUndefined();
    // As before: with no shared tab, the reader takes the ordinary request.
    expect(ws.shows("reader")).toBe(R("c"));
  });

  it("a card with no workspace still opens the review externally", async () => {
    const client = await import("@getpaseo/plugin/client");
    const { useOpenReview } = await import("../client/review-card");
    useOpenReview(null)(R("external"));
    expect(client.openExternalUrl).toHaveBeenCalledWith(R("external"));
  });
});

describe("Home open, a Review tab in a side pane", () => {
  it("focuses the shared side tab, which alone shows the review, even with bystanders served first", () => {
    const ws = workspace("w2-shared");
    const shared = sharedTabBeside(ws, R("first"));
    tick(100);
    const homeId = ws.home();
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("reading")], shared: false, seen: 0 });
    ws.addTab("files", "side", "paseo/file"); // an unrelated panel
    tick(100);
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver([homeId, "reader", shared]); // bystanders see it first
    expect(ws.layout.focus).toHaveBeenCalledTimes(1);
    expect(ws.layout.focus).toHaveBeenCalledWith(shared);
    expect(ws.layout.open).toHaveBeenCalledTimes(2); // the first card and Home; nothing for this card
    expect(ws.shows(shared)).toBe(R("b"));
    expect(ws.history("reader")).toEqual([R("reading")]);
    expect(ws.history(homeId)).toEqual([""]);
  });

  it("addresses a side reader while the shared tab sits in the center, and only that reader takes it", () => {
    const ws = workspace("w2-reader");
    const shared = sharedTabBeside(ws, R("first"));
    ws.move(shared, "center");
    tick(100);
    const homeId = ws.home();
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("reading")], shared: false, seen: 0 });
    tick(100);
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: "reader" });
    ws.deliver([shared, homeId, "reader"]);
    expect(ws.layout.focus).toHaveBeenCalledWith("reader");
    expect(ws.focused()).toBe("reader");
    expect(ws.history("reader")).toEqual([R("reading"), R("b")]);
    expect(ws.history(shared)).toEqual([R("first")]);
    expect(ws.history(homeId)).toEqual([""]);
  });

  it("of several side tabs, takes the focused one, else the first in pane order", () => {
    const ws = workspace("w2-many");
    const homeId = ws.home();
    // Two side panes, listed after the center; tabs added out of pane order.
    ws.addTab("p2-a", "side-2");
    ws.addTab("p1-b", "side");
    ws.addTab("p1-a", "side");
    ws.panes.sort((a, b) => ["center", "side", "side-2"].indexOf(a.id) - ["center", "side", "side-2"].indexOf(b.id));
    for (const tabId of ["p2-a", "p1-b", "p1-a"]) ws.mount(tabId, { history: [], shared: false, seen: 0 });
    ws.focusTab("chat");
    tick(100);
    open.openReviewBeside(ws.layout, ws.id, R("first-in-order"));
    ws.deliver();
    expect(ws.layout.focus).toHaveBeenLastCalledWith("p1-b");
    expect(ws.shows("p1-b")).toBe(R("first-in-order"));
    ws.focusTab("p2-a");
    tick(10);
    open.openReviewBeside(ws.layout, ws.id, R("focused"));
    ws.deliver();
    expect(ws.layout.focus).toHaveBeenLastCalledWith("p2-a");
    expect(ws.shows("p2-a")).toBe(R("focused"));
    expect(ws.history("p1-a")).toEqual([]);
    expect(ws.history(homeId)).toEqual([""]);
  });
});

describe("Home open, the shared tab moved to the center, nothing beside", () => {
  /** Home and the shared tab side by side in the center; returns their ids. */
  function setup(name: string) {
    const ws = workspace(name);
    const shared = sharedTabBeside(ws, R("first"));
    ws.move(shared, "center");
    tick(100);
    const homeId = ws.home();
    tick(100);
    return { ws, shared, homeId };
  }

  for (const when of ["after", "before"]) {
    it(`opens a beside tab that shows the review when it mounts ${when} the request is published`, () => {
      const { ws, shared, homeId } = setup(`w3-${when}`);
      if (when === "before") ws.onOpen = (tabId) => ws.mount(tabId);
      open.openReviewBeside(ws.layout, ws.id, R("b"));
      ws.deliver([shared, homeId, ...[...ws.mounted.keys()].filter((t) => t !== shared && t !== homeId)]);
      expect(ws.layout.open).toHaveBeenLastCalledWith({ panelId: "review" }, { placement: { type: "beside" }, intent: "new" });
      const { tabId } = ws.layout.open.mock.results.at(-1)!.value as { tabId: string };
      expect(pending.latestRequest(ws.id)).toMatchObject({ tabId, shareUrl: R("b") });
      if (when === "after") {
        tick(30);
        ws.mount(tabId);
      }
      expect(ws.tabs.find((t) => t.id === tabId)?.paneId).toBe("side");
      expect(ws.shows(tabId)).toBe(R("b"));
      expect(ws.history(shared)).toEqual([R("first")]);
      expect(ws.history(homeId)).toEqual([""]);
      expect(ws.layout.focus).not.toHaveBeenCalled();
    });
  }

  it("when the beside tab closes before it mounts, nothing takes the review; the card again opens a new tab", () => {
    const { ws, shared, homeId } = setup("w3-closed");
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    const lost = ws.tabs.at(-1)!.id;
    ws.close(lost);
    // A different tab mounts: a fresh Review tab the person opened in the center.
    ws.addTab("other", "center");
    ws.mount("other");
    ws.deliver();
    expect(ws.snapshot()).toEqual({ [shared]: [R("first")], [homeId]: [""], other: [] });
    tick(1_000);
    ws.card(R("b"));
    const again = ws.tabs.at(-1)!.id;
    expect(again).not.toBe(lost);
    expect(ws.tabs.at(-1)!.paneId).toBe("side");
    ws.mount(again);
    expect(ws.shows(again)).toBe(R("b"));
    expect(ws.history("other")).toEqual([]);
  });
});

describe("Home open, the shared tab in the center: a second card", () => {
  function afterFirst(name: string, mountBeside = true) {
    const ws = workspace(name);
    const shared = sharedTabBeside(ws, R("first"));
    ws.move(shared, "center");
    tick(100);
    const homeId = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    if (mountBeside) ws.mount(beside);
    return { ws, shared, homeId, beside };
  }

  it("the same beside tab shows the second review; no third tab opens", () => {
    const { ws, shared, homeId, beside } = afterFirst("w4-after");
    expect(ws.shows(beside)).toBe(R("a"));
    tick(500);
    ws.card(R("b"));
    expect(ws.layout.open).toHaveBeenCalledTimes(3); // first card, Home, the beside tab
    expect(ws.layout.focus).toHaveBeenLastCalledWith(beside);
    expect(ws.history(beside)).toEqual([R("a"), R("b")]);
    expect(ws.history(shared)).toEqual([R("first")]);
    expect(ws.history(homeId)).toEqual([""]);
  });

  it("a second card pressed before the beside tab mounts goes to that same tab", () => {
    const { ws, shared, beside } = afterFirst("w4-before", false);
    tick(3);
    ws.card(R("b"));
    expect(ws.layout.open).toHaveBeenCalledTimes(3);
    ws.mount(beside);
    expect(ws.shows(beside)).toBe(R("b"));
    expect(ws.history(shared)).toEqual([R("first")]);
  });

  it("a second card in the same millisecond is still shown", () => {
    const { ws, beside } = afterFirst("w4-same-ms");
    ws.card(R("b")); // no tick: the same Date.now() as card A
    expect(ws.history(beside)).toEqual([R("a"), R("b")]);
  });

  it("the same link again keeps one entry and opens nothing new", () => {
    const { ws, beside } = afterFirst("w4-repeat");
    tick(50);
    ws.card(R("a"));
    expect(ws.layout.open).toHaveBeenCalledTimes(3);
    expect(ws.history(beside)).toEqual([R("a")]);
    expect(ws.mounted.get(beside)?.state.seen).toBe(pending.latestRequest(ws.id)?.at);
  });

  it("when the beside tab was dragged to the center before B, B opens a new beside tab and the old one keeps A", () => {
    const { ws, shared, beside } = afterFirst("w4-dragged");
    ws.move(beside, "center");
    tick(50);
    ws.card(R("b"));
    const fresh = ws.tabs.at(-1)!.id;
    expect(fresh).not.toBe(beside);
    ws.mount(fresh);
    expect(ws.shows(fresh)).toBe(R("b"));
    expect(ws.history(beside)).toEqual([R("a")]);
    expect(ws.history(shared)).toEqual([R("first")]);
  });
});

describe("Home open, the shared tab in the center: a typed /review link", () => {
  const PAIRED = "https://relay.example.test";
  async function setup(name: string) {
    const links = await import("../client/links");
    const ws = workspace(name);
    const shared = sharedTabBeside(ws, R("first"));
    ws.move(shared, "center");
    tick(100);
    const homeId = ws.home();
    tick(100);
    const submit = (args: string, rpc: () => Promise<{ paired: string[] }>) =>
      links.reviewCommand("review").onSubmit({
        args,
        rpc,
        workspace: { id: ws.id, directory: "/tmp/w" },
        workspaceLayout: ws.layout,
      } as never);
    return { ws, shared, homeId, submit };
  }

  it("a link with a fragment opens beside, without the fragment; the center tab and Home do not change", async () => {
    const { ws, shared, homeId, submit } = await setup("w5-fragment");
    await submit(`${R("b")}#section-2`, async () => ({ paired: [] }));
    ws.deliver();
    const beside = ws.tabs.at(-1)!.id;
    expect(ws.layout.open).toHaveBeenLastCalledWith({ panelId: "review" }, { placement: { type: "beside" }, intent: "new" });
    ws.mount(beside);
    expect(ws.shows(beside)).toBe(R("b"));
    expect(ws.history(shared)).toEqual([R("first")]);
    expect(ws.history(homeId)).toEqual([""]);
  });

  it("a freshly paired origin's link opens beside", async () => {
    const { ws, submit } = await setup("w5-paired");
    await submit(`${PAIRED}/r/abc`, async () => ({ paired: [PAIRED] }));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside);
    expect(ws.shows(beside)).toBe(`${PAIRED}/r/abc`);
  });

  it("a freshly unpaired origin's link, or a failed origins call, opens nothing", async () => {
    const { ws, submit } = await setup("w5-refused");
    const before = pending.latestRequest(ws.id);
    const opens = ws.layout.open.mock.calls.length;
    await expect(submit(`${PAIRED}/r/abc`, async () => ({ paired: [] }))).rejects.toThrow(/is not a Spacedock Review/);
    await expect(
      submit(R("b"), async () => {
        throw new Error("daemon unreachable");
      }),
    ).rejects.toThrow("daemon unreachable");
    expect(ws.layout.open.mock.calls.length).toBe(opens);
    expect(ws.layout.focus).not.toHaveBeenCalled();
    expect(pending.latestRequest(ws.id)).toBe(before);
  });

  it("the shared tab moved into the center while the link is checked: the review still opens beside", async () => {
    const links = await import("../client/links");
    const ws = workspace("w5-moved");
    const shared = sharedTabBeside(ws, R("first"));
    tick(100);
    const homeId = ws.home();
    let answer!: (value: { paired: string[] }) => void;
    const submitted = links.reviewCommand("review").onSubmit({
      args: R("b"),
      rpc: () => new Promise((resolve) => (answer = resolve)),
      workspace: { id: ws.id, directory: "/tmp/w" },
      workspaceLayout: ws.layout,
    } as never);
    ws.move(shared, "center"); // while validation waits
    answer({ paired: [] });
    await submitted;
    ws.deliver();
    const beside = ws.tabs.at(-1)!.id;
    expect(beside).not.toBe(shared);
    ws.mount(beside);
    expect(ws.shows(beside)).toBe(R("b"));
    expect(ws.history(shared)).toEqual([R("first")]);
    expect(ws.history(homeId)).toEqual([""]);
  });
});

describe("a Home tab mounted just before a card's request does not take it", () => {
  for (const before of [51, 50, 49, 20, 0]) {
    it(`Home mounted ${before} ms before the request`, () => {
      const ws = workspace(`w6-${before}`);
      const homeId = ws.home();
      tick(before);
      open.openReviewBeside(ws.layout, ws.id, R("card"));
      ws.deliver([homeId]);
      const beside = ws.tabs.at(-1)!.id;
      ws.mount(beside);
      expect(ws.history(homeId)).toEqual([""]);
      expect(ws.mounted.get(homeId)?.state.own).toBe(true);
      expect(ws.shows(beside)).toBe(R("card"));
    });
  }

  it("Home mounted after the request does not take it either, and still becomes Home", () => {
    const ws = workspace("w6-after");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    const beside = ws.tabs.at(-1)!.id;
    tick(5);
    ws.mount(homeId);
    ws.mount(beside);
    expect(ws.history(homeId)).toEqual([""]);
    expect(ws.mounted.get(homeId)?.state.own).toBe(true);
    expect(ws.shows(beside)).toBe(R("card"));
  });

  it("after a reload (empty registries, ids from 1 again), a persisted Home tab keeps Home and a card still opens beside", async () => {
    const ws = workspace("w6-reload");
    const homeId = ws.home();
    const persisted = ws.mounted.get(homeId)!.state;
    tick(1_000);
    await load(); // the client restarts: nothing registered, request ids start again
    const after = workspace("w6-reload");
    after.addTab(homeId, "center");
    after.mount(homeId, persisted);
    expect(pending.isOwnTab(homeId)).toBe(true);
    tick(30);
    open.openReviewBeside(after.layout, after.id, R("card"));
    expect(pending.latestRequest(after.id)?.id).toBe(1);
    after.deliver();
    const beside = after.tabs.at(-1)!.id;
    after.mount(beside);
    expect(after.history(homeId)).toEqual([""]);
    expect(after.shows(beside)).toBe(R("card"));
  });

  it("Home's request is still taken only by its own tab, and a link's side-by-side request by one tab only", () => {
    const ws = workspace("w6-rules");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    ws.addTab("bystander", "side");
    ws.mount("bystander"); // mounted after the Home request
    ws.mount(homeId);
    expect(ws.history("bystander")).toEqual([]);
    expect(ws.mounted.get(homeId)?.state.own).toBe(true);
    // A link's "new" request: the first tab mounted after it claims it, a second does not.
    tick(10);
    pending.requestReview(ws.id, R("side-by-side"), "new");
    ws.addTab("n1", "side");
    ws.addTab("n2", "side");
    ws.mount("n1");
    ws.mount("n2");
    expect(ws.history("n1")).toEqual([R("side-by-side")]);
    expect(ws.history("n2")).toEqual([]);
  });
});

describe("of several side tabs, the focused one, else the first in pane order; being shared does not override it", () => {
  function setup(name: string) {
    const ws = workspace(name);
    const shared = sharedTabBeside(ws, R("first")); // the shared tab, first in the side pane
    tick(100);
    const homeId = ws.home();
    ws.addTab("reader", "side-2");
    ws.mount("reader", { history: [R("reading")], shared: false, seen: 0 });
    tick(100);
    return { ws, shared, homeId };
  }

  it("a focused reader is chosen over the shared side tab", () => {
    const { ws, shared, homeId } = setup("order-focused");
    ws.focusTab("reader");
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver([shared, homeId, "reader"]);
    expect(ws.layout.focus).toHaveBeenCalledWith("reader");
    expect(ws.history("reader")).toEqual([R("reading"), R("b")]);
    expect(ws.history(shared)).toEqual([R("first")]);
  });

  it("with nothing focused on the side, a reader earlier in pane order is chosen over the shared tab", () => {
    const { ws, shared, homeId } = setup("order-order");
    ws.move(shared, "side-2"); // the shared tab now comes after the reader
    ws.focusTab("chat");
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver([shared, homeId, "reader"]);
    expect(ws.layout.focus).toHaveBeenCalledWith("reader");
    expect(ws.history("reader")).toEqual([R("reading"), R("b")]);
    expect(ws.history(shared)).toEqual([R("first")]);
  });

  it("a focused shared tab is chosen, and stays the shared tab", () => {
    const { ws, shared } = setup("order-shared-focused");
    ws.focusTab(shared);
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver();
    expect(ws.layout.focus).toHaveBeenCalledWith(shared);
    expect(ws.history(shared)).toEqual([R("first"), R("b")]);
    expect(ws.mounted.get(shared)?.state.shared).toBe(true);
    expect(ws.history("reader")).toEqual([R("reading")]);
  });
});

describe("with a Home tab open, every card request names its tab", () => {
  for (const paneId of ["center", "side"]) {
    it(`a fresh tab that mounts in the ${paneId} after the request does not take the only shared tab's review`, () => {
      const ws = workspace(`named-${paneId}`);
      const shared = sharedTabBeside(ws, R("first"));
      tick(100);
      const homeId = ws.home();
      tick(100);
      expect(pending.sharedTabCount(ws.id)).toBe(1);
      open.openReviewBeside(ws.layout, ws.id, R("b"));
      expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: shared, mode: "shared" });
      tick(5);
      ws.addTab("late", paneId);
      ws.mount("late"); // a fresh Review tab, mounted after publication, sees the request first
      ws.deliver([homeId, shared]);
      expect(ws.history("late")).toEqual([]);
      expect(ws.history(shared)).toEqual([R("first"), R("b")]);
      expect(ws.history(homeId)).toEqual([""]);
    });
  }

  it("every path with Home open publishes a named request: shared tab, reader, new beside tab", () => {
    const ws = workspace("named-all");
    const shared = sharedTabBeside(ws, R("first"));
    tick(100);
    ws.home();
    open.openReviewBeside(ws.layout, ws.id, R("to-shared"));
    expect(pending.latestRequest(ws.id)?.tabId).toBe(shared);
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [], shared: false, seen: 0 });
    ws.focusTab("reader");
    open.openReviewBeside(ws.layout, ws.id, R("to-reader"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: "reader", mode: "shared" });
    ws.move(shared, "center");
    ws.move("reader", "center");
    open.openReviewBeside(ws.layout, ws.id, R("to-new"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: ws.tabs.at(-1)!.id, mode: "new" });
  });
});

describe("Home's own request survives a card pressed before Home mounts", () => {
  for (const order of ["home-first", "beside-first"]) {
    it(`one card, then Home and the beside tab mount (${order})`, () => {
      const ws = workspace(`home-wait-one-${order}`);
      open.openHome(ws.layout, ws.id);
      const homeId = ws.tabs.at(-1)!.id;
      open.openReviewBeside(ws.layout, ws.id, R("card"));
      const beside = ws.tabs.at(-1)!.id;
      tick(5);
      for (const tabId of order === "home-first" ? [homeId, beside] : [beside, homeId]) ws.mount(tabId);
      ws.deliver();
      expect(ws.mounted.get(homeId)?.state).toMatchObject({ history: [""], own: true, shared: false });
      expect(pending.isSharedTab(homeId)).toBe(false);
      expect(ws.shows(beside)).toBe(R("card"));
    });
  }

  it("two cards before Home mounts: Home is Home, the beside tab shows both", () => {
    const ws = workspace("home-wait-two");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside);
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver();
    ws.mount(homeId);
    ws.deliver();
    expect(ws.layout.open).toHaveBeenCalledTimes(2);
    expect(ws.mounted.get(homeId)?.state).toMatchObject({ history: [""], own: true });
    expect(ws.history(beside)).toEqual([R("a"), R("b")]);
  });

  it("once claimed, Home's request no longer stands in for the workspace's latest", () => {
    const ws = workspace("home-wait-claimed");
    const homeId = ws.home();
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    expect(pending.latestRequest(ws.id, homeId)).toMatchObject({ shareUrl: R("card") });
    // A tab that is not Home only ever sees the workspace's latest request.
    expect(pending.latestRequest(ws.id, "someone-else")).toBe(pending.latestRequest(ws.id));
  });
});

describe("a link's side-by-side request keeps its 50 ms window", () => {
  for (const [before, claims] of [
    [51, false],
    [50, true],
    [49, true],
  ] as const) {
    for (const [home, prior] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const label = `${home ? "Home open" : "no Home"}${prior ? ", another request in the same millisecond first" : ""}`;
      it(`a reader mounted ${before} ms before the request ${claims ? "claims" : "does not claim"} it (${label})`, () => {
        const ws = workspace(`window-${before}-${home}-${prior}`);
        if (home) ws.home();
        ws.addTab("reader", "side");
        ws.mount("reader", { history: [], shared: true, seen: 0 });
        tick(before);
        if (prior) pending.requestReview("window-elsewhere", R("prior"));
        pending.requestReview(ws.id, R("link"), "new");
        expect(pending.latestRequest(ws.id)?.at).toBe(Date.now());
        ws.deliver(["reader"]);
        expect(ws.history("reader")).toEqual(claims ? [R("link")] : []);
      });
    }
  }
});

describe("with no Home tab, requests are exactly as before", () => {
  it("each request carries Date.now(), unnamed, even two in the same millisecond", () => {
    const ws = workspace("no-home-stamp");
    ws.card(R("a"));
    const a = pending.latestRequest(ws.id);
    ws.card(R("b"));
    const b = pending.latestRequest(ws.id);
    expect(a).toMatchObject({ at: Date.now(), mode: "shared" });
    expect(b).toMatchObject({ at: Date.now(), mode: "shared" });
    expect(a?.tabId).toBeUndefined();
    expect(b?.tabId).toBeUndefined();
  });

  it("the shared tab treats a second card in the same millisecond as seen, as before", () => {
    const ws = workspace("no-home-same-ms");
    const shared = sharedTabBeside(ws, R("a"));
    tick(100);
    ws.card(R("b"));
    ws.card(R("c")); // same millisecond as b
    expect(ws.history(shared)).toEqual([R("a"), R("b")]);
    tick(1);
    ws.card(R("d"));
    expect(ws.history(shared)).toEqual([R("a"), R("b"), R("d")]);
  });
});

describe("after a reload, a named request at the persisted seen time is still taken", () => {
  for (const shared of [false, true]) {
    it(`by a ${shared ? "shared" : "side-by-side"} tab whose persisted seen equals the request's time`, async () => {
      const at = Date.now();
      const persistedHome = { history: [""], shared: false, seen: at - 10, own: true };
      const persistedTab = { history: [R("before-reload")], shared, seen: at };
      await load(); // ids restart at 1; claims and registries are empty
      const ws = workspace(`reload-${shared}`);
      ws.addTab("home", "center");
      ws.mount("home", persistedHome);
      ws.addTab("side-tab", "side");
      ws.mount("side-tab", persistedTab);
      open.openReviewBeside(ws.layout, ws.id, R("after-reload"));
      expect(pending.latestRequest(ws.id)).toMatchObject({ id: 1, at, tabId: "side-tab", mode: "shared" });
      ws.deliver();
      expect(ws.history("side-tab")).toEqual([R("before-reload"), R("after-reload")]);
      expect(ws.mounted.get("side-tab")?.state).toMatchObject({ seen: at, shared });
      expect(ws.history("home")).toEqual([""]);
      // Delivered again (a re-render), the named request is not taken twice.
      ws.deliver();
      expect(ws.history("side-tab")).toEqual([R("before-reload"), R("after-reload")]);
    });
  }
});

describe("a newer Home request drops an older one no tab has claimed, as before", () => {
  /** Home pressed twice before either tab mounts; optionally a card in between or after. */
  function twice(name: string, card: "none" | "between" | "after") {
    const ws = workspace(name);
    open.openHome(ws.layout, ws.id);
    const first = ws.tabs.at(-1)!.id;
    if (card === "between") open.openReviewBeside(ws.layout, ws.id, R("card"));
    tick(3);
    open.openHome(ws.layout, ws.id);
    const second = ws.tabs.at(-1)!.id;
    if (card === "after") open.openReviewBeside(ws.layout, ws.id, R("card"));
    return { ws, first, second };
  }

  for (const order of ["first-mounts-first", "second-mounts-first"]) {
    it(`two Home presses before mount (${order}): only the second tab becomes Home`, () => {
      const { ws, first, second } = twice(`home-twice-${order}`, "none");
      const mounts = order === "first-mounts-first" ? [first, second] : [second, first];
      for (const tabId of mounts) ws.mount(tabId);
      ws.deliver();
      // As before: the first tab never sees a request it may take and keeps its fresh state.
      expect(ws.mounted.get(first)?.state).toEqual({ history: [], shared: true, seen: 0 });
      expect(ws.mounted.get(second)?.state).toMatchObject({ history: [""], own: true, shared: false });
      // The same result as before this change: the latest request is the second Home request.
      expect(pending.latestRequest(ws.id)).toMatchObject({ mode: "home", tabId: second });
    });
  }

  for (const card of ["between", "after"] as const) {
    it(`two Home presses with a card ${card === "between" ? "between them" : "after them"}: the second is Home`, () => {
      const { ws, first, second } = twice(`home-twice-card-${card}`, card);
      const beside = ws.tabs.find((t) => t.paneId === "side")!.id;
      for (const tabId of [first, second, beside]) ws.mount(tabId);
      ws.deliver();
      expect(ws.mounted.get(second)?.state).toMatchObject({ history: [""], own: true });
      expect(ws.mounted.get(first)?.state.own).toBeUndefined();
      expect(ws.history(first)).toEqual([]);
      // After them, the card goes beside. Between them, the second Home request replaces it as the
      // workspace's latest, as a Home press replaces a pending review.
      expect(ws.history(beside)).toEqual(card === "after" ? [R("card")] : []);
    });
  }

  it("one Home press, then cards before Home mounts: Home stays Home", () => {
    const ws = workspace("home-twice-one-press");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    open.openReviewBeside(ws.layout, ws.id, R("card-2"));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(homeId);
    ws.mount(beside);
    ws.deliver();
    expect(ws.mounted.get(homeId)?.state).toMatchObject({ history: [""], own: true });
    expect(ws.history(beside)).toEqual([R("card-2")]);
  });

  it("Home requests of different workspaces do not drop each other", () => {
    const a = workspace("home-twice-ws-a");
    const b = workspace("home-twice-ws-b");
    open.openHome(a.layout, a.id);
    const homeA = a.tabs.at(-1)!.id;
    open.openHome(b.layout, b.id);
    open.openReviewBeside(a.layout, a.id, R("card"));
    a.mount(homeA);
    expect(a.mounted.get(homeA)?.state).toMatchObject({ history: [""], own: true });
  });
});

describe("Home open: only a Review tab in a visible side pane counts as beside", () => {
  function setup(name: string) {
    const ws = workspace(name);
    const homeId = ws.home();
    tick(100);
    return { ws, homeId };
  }

  for (const [label, paneId] of [
    ["in a hidden Explorer", "explorer"],
    ["shown over the workspace on a phone", null],
  ] as const) {
    it(`a Review tab ${label} is not chosen; a new tab opens beside`, () => {
      const { ws, homeId } = setup(`unlisted-${paneId}`);
      ws.addUnlisted("hidden", paneId);
      ws.mount("hidden", { history: [R("hidden")], shared: false, seen: 0 });
      ws.focusTab("hidden");
      open.openReviewBeside(ws.layout, ws.id, R("b"));
      ws.deliver();
      expect(ws.layout.focus).not.toHaveBeenCalled();
      expect(ws.layout.open).toHaveBeenLastCalledWith({ panelId: "review" }, { placement: { type: "beside" }, intent: "new" });
      const beside = ws.tabs.at(-1)!.id;
      ws.mount(beside);
      expect(ws.shows(beside)).toBe(R("b"));
      expect(ws.history("hidden")).toEqual([R("hidden")]);
      expect(ws.history(homeId)).toEqual([""]);
    });
  }

  it("a Review tab in a shown Explorer is not a side tab either", () => {
    const { ws } = setup("explorer-shown");
    ws.showExplorer(["in-explorer"]);
    ws.mount("in-explorer", { history: [], shared: false, seen: 0 });
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver();
    expect(ws.layout.focus).not.toHaveBeenCalled();
    expect(ws.history("in-explorer")).toEqual([]);
  });

  it("with a hidden tab and a visible side tab, the visible side tab is chosen even when the hidden one is focused", () => {
    const { ws } = setup("unlisted-and-side");
    ws.addUnlisted("overlay", null);
    ws.mount("overlay", { history: [], shared: false, seen: 0 });
    ws.addTab("visible", "side");
    ws.mount("visible", { history: [], shared: false, seen: 0 });
    ws.focusTab("overlay");
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver();
    expect(ws.layout.focus).toHaveBeenCalledWith("visible");
    expect(ws.shows("visible")).toBe(R("b"));
    expect(ws.history("overlay")).toEqual([]);
  });
});

describe("Home open: the tab a card names keeps its shared role", () => {
  it("a persisted shared side tab not mounted yet stays the shared tab when it takes the review", () => {
    const ws = workspace("role-unmounted");
    const homeId = ws.home();
    ws.addTab("persisted", "side"); // open since before a reload; not mounted, so not registered
    expect(pending.isSharedTab("persisted")).toBe(false);
    tick(100);
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: "persisted", mode: "shared" });
    ws.mount("persisted", { history: [R("before")], shared: true, seen: 1 });
    ws.deliver([homeId]);
    expect(ws.mounted.get("persisted")?.state).toMatchObject({ history: [R("before"), R("b")], shared: true });
    expect(pending.isSharedTab("persisted")).toBe(true);
  });

  it("a mounted side-by-side tab stays side by side", () => {
    const ws = workspace("role-reader");
    ws.home();
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [], shared: false, seen: 0 });
    open.openReviewBeside(ws.layout, ws.id, R("b"));
    ws.deliver();
    expect(ws.mounted.get("reader")?.state).toMatchObject({ history: [R("b")], shared: false });
  });

  for (const when of ["after it mounted", "before it mounted"]) {
    it(`the beside tab opened for a card stays side by side when a second card comes ${when}`, () => {
      const ws = workspace(`role-beside-${when.split(" ")[0]}`);
      ws.home();
      tick(100);
      open.openReviewBeside(ws.layout, ws.id, R("a"));
      const beside = ws.tabs.at(-1)!.id;
      if (when.startsWith("after")) ws.mount(beside);
      tick(5);
      open.openReviewBeside(ws.layout, ws.id, R("b"));
      // Before its first review is taken the tab is still to read side by side ("new"); after, it keeps
      // the role it has ("shared" names the request, the tab's own flag stays false).
      const mode = when.startsWith("after") ? "shared" : "new";
      expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: beside, mode });
      if (!ws.mounted.has(beside)) ws.mount(beside);
      ws.deliver();
      expect(ws.mounted.get(beside)?.state.shared).toBe(false);
      expect(ws.shows(beside)).toBe(R("b"));
      expect(pending.isSharedTab(beside)).toBe(false);
    });
  }
});

describe("a claimed Home request stops waiting for its tab", () => {
  it("once Home claims it, the Home tab reads the workspace's latest request", () => {
    const ws = workspace("home-claimed");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    expect(pending.latestRequest(ws.id, homeId)).toMatchObject({ mode: "home", tabId: homeId });
    ws.mount(homeId);
    expect(ws.mounted.get(homeId)?.state.own).toBe(true);
    expect(pending.latestRequest(ws.id, homeId)).toMatchObject({ shareUrl: R("card") });
    expect(pending.latestRequest(ws.id, homeId)).toBe(pending.latestRequest(ws.id));
  });

  it("a claim of another request leaves the Home request waiting", () => {
    const ws = workspace("home-other-claim");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside); // claims the card's request
    expect(pending.latestRequest(ws.id, homeId)).toMatchObject({ mode: "home", tabId: homeId });
  });
});

describe("a beside tab that became the shared tab while Home was closed stays shared", () => {
  it("Home closes, the beside tab is promoted, Home reopens, a card is pressed: the tab keeps its shared role", () => {
    const ws = workspace("promoted");
    const firstHome = ws.home();
    tick(100);
    ws.card(R("a")); // opens a beside tab for the card
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside);
    expect(ws.mounted.get(beside)?.state.shared).toBe(false);
    // Home closes; with no shared tab open, the next card's ordinary request promotes the beside tab.
    ws.close(firstHome);
    tick(100);
    ws.card(R("b"));
    expect(ws.layout.open).toHaveBeenLastCalledWith({ panelId: "review" }, { placement: { type: "beside" } });
    expect(ws.mounted.get(beside)?.state).toMatchObject({ shared: true, history: [R("a"), R("b")] });
    expect(pending.isSharedTab(beside)).toBe(true);
    // Home reopens and a card is pressed: the tab takes it and is still the shared tab.
    tick(100);
    const secondHome = ws.home();
    tick(100);
    ws.card(R("c"));
    expect(ws.layout.focus).toHaveBeenLastCalledWith(beside);
    expect(ws.mounted.get(beside)?.state).toMatchObject({ shared: true, history: [R("a"), R("b"), R("c")] });
    expect(pending.isSharedTab(beside)).toBe(true);
    expect(ws.history(secondHome)).toEqual([""]);
  });

  it("a beside tab closed before it took its first review leaves nothing behind for a new tab", () => {
    const ws = workspace("closed-beside");
    ws.home();
    tick(100);
    ws.card(R("a"));
    const lost = ws.tabs.at(-1)!.id;
    ws.close(lost);
    tick(10);
    ws.card(R("b"));
    const fresh = ws.tabs.at(-1)!.id;
    expect(fresh).not.toBe(lost);
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: fresh, mode: "new" });
    ws.mount(fresh);
    expect(ws.mounted.get(fresh)?.state).toMatchObject({ shared: false, history: [R("b")] });
  });
});

// Each sequence below names the role every Review tab ends with: Home stays Home ("own"), a tab opened
// beside for a card reads side by side (a reader, shared: false), and the shared tab stays shared.
describe("tab roles, sequence by sequence", () => {
  const role = (ws: ReturnType<typeof workspace>, tabId: string) => {
    const state = ws.mounted.get(tabId)?.state;
    if (!state) return "not mounted";
    return state.own ? "own" : state.shared ? "shared" : "reader";
  };

  it("Home open, one card, its beside tab mounts much later: a reader showing the card", () => {
    const ws = workspace("seq-late");
    const homeId = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    tick(60_000);
    ws.mount(beside);
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("a")]);
    expect(role(ws, homeId)).toBe("own");
  });

  it("Home open, three cards before the beside tab mounts: one reader showing the last", () => {
    const ws = workspace("seq-three");
    const homeId = ws.home();
    tick(100);
    for (const name of ["a", "b", "c"]) {
      ws.card(R(name));
      tick(5);
    }
    const reviewTabs = ws.tabs.filter((t) => t.panelId === QUALIFIED);
    expect(reviewTabs.map((t) => t.id)).toHaveLength(2);
    const beside = reviewTabs.find((t) => t.id !== homeId)!.id;
    ws.mount(beside);
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("c")]);
    expect(role(ws, homeId)).toBe("own");
  });

  it("two workspaces with Home open: cards A1, B1, A2 before either beside tab mounts; both mount readers", () => {
    const a = workspace("seq-ws-a");
    const b = workspace("seq-ws-b");
    const homeA = a.home();
    const homeB = b.home();
    tick(100);
    a.card(R("a1"));
    const besideA = a.tabs.at(-1)!.id;
    tick(5);
    b.card(R("b1"));
    const besideB = b.tabs.at(-1)!.id;
    tick(5);
    a.card(R("a2"));
    expect(a.tabs.at(-1)!.id).toBe(besideA); // A2 goes to the same beside tab
    a.mount(besideA);
    b.mount(besideB);
    expect(role(a, besideA)).toBe("reader");
    expect(a.history(besideA)).toEqual([R("a2")]);
    expect(pending.isSharedTab(besideA)).toBe(false);
    expect(role(b, besideB)).toBe("reader");
    expect(b.history(besideB)).toEqual([R("b1")]);
    expect(role(a, homeA)).toBe("own");
    expect(role(b, homeB)).toBe("own");
  });

  it("Home open, the beside reader has taken A, then B: the same reader shows B", () => {
    const ws = workspace("seq-reader-ab");
    const homeId = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside);
    tick(10);
    ws.card(R("b"));
    expect(ws.tabs.at(-1)!.id).toBe(beside);
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("a"), R("b")]);
    expect(role(ws, homeId)).toBe("own");
  });

  it("Home open, a shared and a reader beside: the focused one takes the card, else the first in pane order", () => {
    const ws = workspace("seq-focus");
    const homeId = ws.home();
    ws.addTab("shared", "side");
    ws.mount("shared", { history: [R("s")], shared: true, seen: 0 });
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("r")], shared: false, seen: 0 });
    tick(100);
    ws.focusTab("reader");
    ws.card(R("a"));
    expect(ws.history("reader")).toEqual([R("r"), R("a")]);
    expect(ws.history("shared")).toEqual([R("s")]);
    tick(10);
    ws.focusTab(homeId);
    ws.card(R("b"));
    expect(ws.history("shared")).toEqual([R("s"), R("b")]);
    expect(ws.history("reader")).toEqual([R("r"), R("a")]);
    expect(role(ws, "shared")).toBe("shared");
    expect(role(ws, "reader")).toBe("reader");
    expect(role(ws, homeId)).toBe("own");
  });

  it("Home open, the beside tab closes before it mounts: the next card opens a fresh reader", () => {
    const ws = workspace("seq-closed");
    const homeId = ws.home();
    tick(100);
    ws.card(R("a"));
    const lost = ws.tabs.at(-1)!.id;
    ws.close(lost);
    tick(10);
    ws.card(R("b"));
    const fresh = ws.tabs.at(-1)!.id;
    expect(fresh).not.toBe(lost);
    ws.mount(fresh);
    expect(role(ws, fresh)).toBe("reader");
    expect(ws.history(fresh)).toEqual([R("b")]);
    expect(role(ws, homeId)).toBe("own");
  });

  it("Home open, the only reader moved into the center and focused: the next card opens a new reader beside", () => {
    const ws = workspace("seq-center");
    const homeId = ws.home();
    tick(100);
    ws.card(R("a"));
    const moved = ws.tabs.at(-1)!.id;
    ws.mount(moved);
    ws.move(moved, "center");
    ws.focusTab(moved);
    tick(10);
    ws.card(R("b"));
    const fresh = ws.tabs.at(-1)!.id;
    expect(fresh).not.toBe(moved);
    ws.mount(fresh);
    expect(role(ws, moved)).toBe("reader");
    expect(ws.history(moved)).toEqual([R("a")]);
    expect(role(ws, fresh)).toBe("reader");
    expect(ws.history(fresh)).toEqual([R("b")]);
    expect(role(ws, homeId)).toBe("own");
  });

  it("Home closed, a shared tab and a reader mounted: the shared tab takes the card, the reader keeps its review", () => {
    const ws = workspace("seq-no-home");
    ws.addTab("shared", "side");
    ws.mount("shared", { history: [R("s")], shared: true, seen: 0 });
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("r")], shared: false, seen: 0 });
    tick(100);
    ws.card(R("a"));
    expect(ws.history("shared")).toEqual([R("s"), R("a")]);
    expect(ws.history("reader")).toEqual([R("r")]);
    expect(role(ws, "shared")).toBe("shared");
    expect(role(ws, "reader")).toBe("reader");
  });

  it("a reader that took its first card is promoted while Home is closed; Home reopens: it stays shared", () => {
    const ws = workspace("seq-promoted");
    const firstHome = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.mount(beside);
    expect(role(ws, beside)).toBe("reader");
    ws.close(firstHome);
    tick(100);
    ws.card(R("b"));
    expect(role(ws, beside)).toBe("shared");
    tick(100);
    const secondHome = ws.home();
    tick(100);
    ws.card(R("c"));
    expect(role(ws, beside)).toBe("shared");
    expect(ws.history(beside)).toEqual([R("a"), R("b"), R("c")]);
    expect(role(ws, secondHome)).toBe("own");
  });

  it("Home closes before the beside tab mounts, a card is pressed, the tab mounts shared; Home reopens: it stays shared", () => {
    const ws = workspace("seq-superseded");
    const firstHome = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.close(firstHome); // before the beside tab mounts, so A is never taken
    tick(100);
    ws.card(R("b"));
    ws.mount(beside);
    expect(role(ws, beside)).toBe("shared");
    expect(ws.history(beside)).toEqual([R("b")]);
    tick(100);
    const secondHome = ws.home();
    tick(100);
    ws.card(R("c"));
    expect(ws.layout.focus).toHaveBeenLastCalledWith(beside);
    expect(role(ws, beside)).toBe("shared");
    expect(pending.isSharedTab(beside)).toBe(true);
    expect(ws.history(beside)).toEqual([R("b"), R("c")]);
    expect(role(ws, secondHome)).toBe("own");
  });

  /**
   * A shared tab mounted in the center; Home opens and card A opens a beside tab; Home closes before
   * that tab mounts and card B goes to the center tab. Returns the ids, with Home closed.
   */
  const centerTakesB = (ws: ReturnType<typeof workspace>) => {
    ws.addTab("center-shared", "center");
    ws.mount("center-shared");
    const firstHome = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.close(firstHome);
    tick(100);
    ws.card(R("b"));
    expect(ws.history("center-shared")).toEqual([R("b")]);
    return beside;
  };
  /** Reopens Home and presses card C. */
  const reopenHomeAndPressC = (ws: ReturnType<typeof workspace>) => {
    tick(100);
    const secondHome = ws.home();
    tick(100);
    ws.card(R("c"));
    return secondHome;
  };

  it("a shared tab in the center takes the card pressed with Home closed; the beside tab that mounts after Home reopens is a reader", () => {
    const ws = workspace("seq-center-takes");
    const beside = centerTakesB(ws);
    const secondHome = reopenHomeAndPressC(ws);
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: beside, mode: "new" });
    ws.mount(beside);
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("c")]);
    expect(role(ws, "center-shared")).toBe("shared");
    expect(ws.history("center-shared")).toEqual([R("b")]);
    expect(pending.sharedTabCount(ws.id)).toBe(1);
    expect(role(ws, secondHome)).toBe("own");
  });

  it("the center tab and the beside tab both take the card pressed with Home closed; at the next card with Home open the beside tab reads side by side again, so only the center tab follows the next card with Home closed", () => {
    const ws = workspace("seq-center-takes-early");
    const beside = centerTakesB(ws);
    ws.mount(beside); // a fresh tab takes the ordinary request as shared, as any fresh tab does
    expect(role(ws, beside)).toBe("shared");
    expect(ws.history(beside)).toEqual([R("b")]);
    const secondHome = reopenHomeAndPressC(ws);
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: beside, mode: "new" });
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("b"), R("c")]);
    expect(pending.sharedTabCount(ws.id)).toBe(1);
    expect(role(ws, secondHome)).toBe("own");
    ws.close(secondHome);
    tick(100);
    ws.card(R("d"));
    expect(ws.history("center-shared")).toEqual([R("b"), R("d")]);
    expect(ws.history(beside)).toEqual([R("b"), R("c")]);
    expect(role(ws, beside)).toBe("reader");
  });

  it("the center tab takes the card pressed with Home closed; the beside tab mounts after Home reopens, before the next card, and is a reader at that card", () => {
    const ws = workspace("seq-center-takes-reopen");
    const beside = centerTakesB(ws);
    tick(100);
    const secondHome = ws.home();
    tick(10);
    ws.mount(beside); // registers as shared, but never took the card pressed with Home closed
    expect(ws.history(beside)).toEqual([]);
    tick(100);
    ws.card(R("c"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: beside, mode: "new" });
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("c")]);
    expect(role(ws, "center-shared")).toBe("shared");
    expect(pending.sharedTabCount(ws.id)).toBe(1);
    expect(role(ws, secondHome)).toBe("own");
  });

  it("the center-tab sequence in two workspaces, step by step: each beside tab mounts a reader, each center tab stays the one shared tab", () => {
    const a = workspace("seq-center-ws-a");
    const b = workspace("seq-center-ws-b");
    for (const ws of [a, b]) {
      ws.addTab("center-shared", "center");
      ws.mount("center-shared");
    }
    const firstHomes = [a.home(), b.home()];
    tick(100);
    a.card(R("a"));
    const besideA = a.tabs.at(-1)!.id;
    b.card(R("a"));
    const besideB = b.tabs.at(-1)!.id;
    a.close(firstHomes[0]);
    b.close(firstHomes[1]);
    tick(100);
    a.card(R("b"));
    b.card(R("b"));
    tick(100);
    const secondHomes = [a.home(), b.home()];
    tick(100);
    a.card(R("c"));
    b.card(R("c"));
    b.mount(besideB);
    a.mount(besideA);
    for (const [ws, beside, home] of [
      [a, besideA, secondHomes[0]],
      [b, besideB, secondHomes[1]],
    ] as const) {
      expect(role(ws, beside)).toBe("reader");
      expect(ws.history(beside)).toEqual([R("c")]);
      expect(role(ws, "center-shared")).toBe("shared");
      expect(pending.sharedTabCount(ws.id)).toBe(1);
      expect(role(ws, home)).toBe("own");
    }
  });

  it("Home closes before the beside tab mounts, a card is pressed, Home reopens, then the tab mounts: it never took the card, so it is a reader at the next card", () => {
    const ws = workspace("seq-superseded-late");
    const firstHome = ws.home();
    tick(100);
    ws.card(R("a"));
    const beside = ws.tabs.at(-1)!.id;
    ws.close(firstHome);
    tick(100);
    ws.card(R("b"));
    tick(100);
    const secondHome = ws.home();
    tick(10);
    ws.mount(beside); // Home's request is the latest now, so the tab takes nothing
    expect(ws.history(beside)).toEqual([]);
    expect(pending.ordinaryTakenBy(beside)).toBeUndefined();
    tick(100);
    ws.card(R("c"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ tabId: beside, mode: "new" });
    expect(role(ws, beside)).toBe("reader");
    expect(ws.history(beside)).toEqual([R("c")]);
    expect(role(ws, secondHome)).toBe("own");
  });

  it("after a reload with Home mounted again, a reader and the shared tab each take a card and keep their roles", () => {
    const ws = workspace("seq-reload");
    const seen = Date.now() - 1_000;
    ws.addTab("home", "center");
    ws.mount("home", { history: [""], shared: false, seen, own: true });
    ws.addTab("reader", "side");
    ws.addTab("shared", "side");
    tick(100);
    ws.focusTab("reader");
    ws.card(R("a")); // the reader has not remounted yet
    ws.mount("reader", { history: [R("r")], shared: false, seen });
    ws.mount("shared", { history: [R("s")], shared: true, seen });
    tick(10);
    ws.focusTab("shared");
    ws.card(R("b"));
    expect(ws.history("reader")).toEqual([R("r"), R("a")]);
    expect(ws.history("shared")).toEqual([R("s"), R("b")]);
    expect(role(ws, "reader")).toBe("reader");
    expect(role(ws, "shared")).toBe("shared");
    expect(role(ws, "home")).toBe("own");
  });

  it("unchanged here: after a reload, a card pressed before Home remounts is the ordinary request, and a lone reader takes it as the shared tab", () => {
    const ws = workspace("seq-reload-early");
    const seen = Date.now() - 1_000;
    ws.addTab("home", "center"); // open, not mounted yet, so not known as Home
    ws.addTab("reader", "side");
    ws.mount("reader", { history: [R("r")], shared: false, seen });
    tick(100);
    open.openReviewBeside(ws.layout, ws.id, R("a"));
    expect(pending.latestRequest(ws.id)).toMatchObject({ shareUrl: R("a"), mode: "shared" });
    expect(pending.latestRequest(ws.id)?.tabId).toBeUndefined();
    ws.deliver(["reader"]);
    expect(role(ws, "reader")).toBe("shared");
    ws.mount("home", { history: [""], shared: false, seen, own: true });
    expect(role(ws, "home")).toBe("own");
  });

  it("toolbar side-by-side request: a shared tab mounted 51 ms before stays shared, the new tab 500 ms after becomes the reader", () => {
    const ws = workspace("seq-toolbar-51");
    ws.addTab("old", "side");
    ws.mount("old", { history: [R("s")], shared: true, seen: 0 });
    tick(51);
    pending.requestReview(ws.id, R("x"), "new");
    ws.deliver(["old"]);
    tick(500);
    ws.addTab("fresh", "side");
    ws.mount("fresh");
    expect(role(ws, "old")).toBe("shared");
    expect(ws.history("old")).toEqual([R("s")]);
    expect(role(ws, "fresh")).toBe("reader");
    expect(ws.history("fresh")).toEqual([R("x")]);
  });

  it("unchanged here: toolbar side-by-side request, a shared tab mounted exactly 50 ms before claims it first and becomes the reader", () => {
    const ws = workspace("seq-toolbar-50");
    ws.addTab("old", "side");
    ws.mount("old", { history: [R("s")], shared: true, seen: 0 });
    tick(50);
    pending.requestReview(ws.id, R("x"), "new");
    ws.deliver(["old"]);
    tick(500);
    ws.addTab("fresh", "side");
    ws.mount("fresh");
    expect(role(ws, "old")).toBe("reader");
    expect(ws.history("old")).toEqual([R("x")]);
    expect(role(ws, "fresh")).toBe("shared");
    expect(ws.history("fresh")).toEqual([]);
  });

  it("a toolbar side-by-side request replaced by a card before its tab mounts makes no reader; the fresh tab takes the card as shared", () => {
    const ws = workspace("seq-toolbar-replaced");
    ws.addTab("old", "side");
    ws.mount("old", { history: [R("r")], shared: false, seen: 0 });
    tick(100);
    pending.requestReview(ws.id, R("x"), "new");
    ws.deliver(["old"]); // mounted too early to claim it
    tick(10);
    pending.requestReview(ws.id, R("b")); // an ordinary card replaces it
    tick(10);
    ws.addTab("fresh", "side");
    ws.mount("fresh");
    ws.deliver(["old"]);
    expect(role(ws, "fresh")).toBe("shared");
    expect(ws.history("fresh")).toEqual([R("b")]);
    expect(role(ws, "old")).toBe("reader");
    expect(ws.history("old")).toEqual([R("r")]);
  });
});

// Every interleaving, up to a fixed length, of what a user does in a workspace that starts with Home
// closed and, in one start, a mounted shared tab in the center. One step presses a card in another
// workspace that has Home open. Three rules must hold after every card pressed with Home open, the one
// step that decides a beside tab's role:
//  - at most one tab follows the next card pressed with Home closed (at most one mounted shared tab);
//  - a tab opened beside for a card with Home open that has mounted and never took an ordinary request
//    is a reader;
//  - the card does not take away the workspace's only shared tab when that tab took an ordinary request.
type Step = "card, Home open" | "card, Home closed" | "open Home" | "close Home" | "mount beside" | "card elsewhere";
const STEPS: Step[] = ["card, Home open", "card, Home closed", "open Home", "close Home", "mount beside", "card elsewhere"];

/** Plays `steps`; returns the first broken rule with its step, "skip" when a step has nothing to do, or null. */
function play(name: string, center: boolean, steps: Step[], everyStep: boolean): string | null {
  const ws = workspace(name);
  const other = workspace(`${name}-other`);
  other.home();
  if (center) {
    ws.addTab("center-shared", "center");
    ws.mount("center-shared");
  }
  let homeId: string | null = null;
  const beside: string[] = []; // opened beside for a card with Home open
  let card = 0;
  let broken: string | null = null;
  const sharedTabs = () => [...ws.mounted.values()].filter((tab) => tab.state.shared && !tab.state.own);
  for (const [index, step] of steps.entries()) {
    tick(10);
    const sharedBefore = sharedTabs();
    if (step === "card, Home open" || step === "card, Home closed") {
      const before = new Set(ws.tabs.map((t) => t.id));
      ws.card(R(`card-${++card}`));
      if (step === "card, Home open") beside.push(...ws.tabs.filter((t) => !before.has(t.id)).map((t) => t.id));
    } else if (step === "card elsewhere") other.card(R(`elsewhere-${++card}`));
    else if (step === "open Home") homeId = ws.home();
    else if (step === "close Home") {
      ws.close(homeId!);
      homeId = null;
    } else {
      const next = beside.find((tabId) => !ws.mounted.has(tabId));
      if (!next) return "skip"; // the cards went to a tab already open beside
      ws.mount(next);
    }
    if (broken || (!everyStep && step !== "card, Home open")) continue;
    const at = `after step ${index + 1}`;
    const shared = sharedTabs();
    if (shared.length > 1) broken = `two shared tabs ${at}`;
    else if (beside.some((tabId) => ws.mounted.get(tabId)?.state.shared && !ws.mounted.get(tabId)?.tookOrdinary))
      broken = `a beside tab that took no ordinary request is shared ${at}`;
    else if (step === "card, Home open" && sharedBefore.length === 1 && sharedBefore[0].tookOrdinary && shared.length === 0)
      broken = `the only shared tab, which took an ordinary request, lost ${at}`;
  }
  return broken;
}

/** Every sequence of 1 to `length` steps that a user can take: Home opens only when closed, and so on. */
function sequences(length: number): Step[][] {
  const out: Step[][] = [];
  const grow = (steps: Step[], homeOpen: boolean, waiting: number) => {
    if (steps.length > 0) out.push(steps);
    if (steps.length === length) return;
    for (const step of STEPS) {
      if (step === "card, Home open" && !homeOpen) continue;
      if ((step === "card, Home closed" || step === "open Home") && homeOpen) continue;
      if (step === "close Home" && !homeOpen) continue;
      if (step === "mount beside" && waiting === 0) continue;
      grow(
        [...steps, step],
        step === "open Home" ? true : step === "close Home" ? false : homeOpen,
        waiting + (step === "mount beside" ? -1 : step === "card, Home open" ? 1 : 0),
      );
    }
  };
  grow([], false, 0);
  return out;
}

describe("every interleaving of up to 7 steps keeps the beside-tab rules", () => {
  it("checks each one after every card pressed with Home open", () => {
    let played = 0;
    const broken: string[] = [];
    for (const center of [true, false]) {
      sequences(7).forEach((steps, n) => {
        const failure = play(`every-${center}-${n}`, center, steps, false);
        if (failure === "skip") return;
        played++;
        if (failure) broken.push(`${center ? "center" : "no center"}: ${steps.join(" > ")}`);
      });
    }
    expect(played).toBe(9044);
    expect(broken).toEqual([]);
  });
});
