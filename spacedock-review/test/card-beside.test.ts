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
    const nextState = pending.nextTabState(tab.state, pending.latestRequest(id), {
      tabId: tab.id,
      mountedAt: tab.mountedAt,
      sharedTabs: pending.sharedTabCount(id),
      claim: pending.claimRequest,
    });
    if (!nextState) return;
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

describe("case 1: no Home tab, a card opens the review in the side pane as before", () => {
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

describe("case 2: Home open, a Review tab in a side pane", () => {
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

describe("case 3: Home open, the shared tab moved to the center, nothing beside", () => {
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

describe("case 4: case 3, then a second card", () => {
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

describe("case 5: case 3 through a typed /review link", () => {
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

describe("case 6: a Home tab mounted just before a card's request does not take it", () => {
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

  it("Home mounted after the request does not take it either", () => {
    const ws = workspace("w6-after");
    open.openHome(ws.layout, ws.id);
    const homeId = ws.tabs.at(-1)!.id;
    open.openReviewBeside(ws.layout, ws.id, R("card"));
    const beside = ws.tabs.at(-1)!.id;
    tick(5);
    ws.mount(homeId);
    ws.mount(beside);
    expect(ws.history(homeId)).toEqual([]);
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
