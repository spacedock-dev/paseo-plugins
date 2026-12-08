// The header button: one per workspace, opening Home in a new tab of the main area; and a card still
// opening its review in the side pane, Home tab or not.
import { describe, expect, it, vi } from "vitest";
import { addHeaderButtons, HOME_BUTTON_ID } from "../client/header-buttons";
import { openHome, openReviewBeside } from "../client/open";
import {
  claimRequest,
  latestRequest,
  nextTabState,
  registerSharedTab,
  type ReviewRequest,
  requestReview,
  sharedTabCount,
  type TabFollow,
} from "../client/pending";

type Update = { kind: "upsert"; workspace: { id: string } } | { kind: "remove"; id: string };
const page = (ids: string[], nextCursor: string | null = null) => ({
  entries: ids.map((id) => ({ id })),
  pageInfo: { hasMore: nextCursor !== null, nextCursor, prevCursor: null },
});

/** A client whose host has the given pages of workspaces; `send` delivers a workspace update. */
function fakeClient(pages: ReturnType<typeof page>[]) {
  const shown = new Map<string, { title: string; onPress(): void }>();
  const added = vi.fn();
  let handler: ((update: Update) => void) | undefined;
  const release = vi.fn(async () => {});
  const list = vi.fn(async (options: { subscribe?: object; page?: { cursor?: string } }) => {
    const index = options.page?.cursor ? Number(options.page.cursor) : 0;
    return { ...pages[index], ...(options.subscribe ? { subscription: { release } } : {}) };
  });
  const client = {
    addHeaderButton: ({ id, workspaceId, button }: { id: string; workspaceId: string; button: { title: string; behavior: { onPress(): void } } }) => {
      added(id, workspaceId);
      shown.set(workspaceId, { title: button.title, onPress: button.behavior.onPress });
      return { update: vi.fn(), remove: () => shown.delete(workspaceId) };
    },
    paseo: {
      workspaces: {
        list,
        subscribe: (next: (update: Update) => void) => {
          handler = next;
          return () => (handler = undefined);
        },
      },
    },
  };
  return { client: client as never, shown, added, list, release, send: (update: Update) => handler?.(update) };
}

const button = (_workspaceId: string) => ({
  title: "Spacedock Review",
  icon: "Book" as never,
  behavior: { kind: "action" as const, onPress: vi.fn() },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("case 1: every workspace header shows a Spacedock Review button", () => {
  it("adds one button to each workspace on every page of the list", async () => {
    const fake = fakeClient([page(["w1", "w2"], "1"), page(["w3"])]);
    const stop = addHeaderButtons(fake.client, button);
    await settle();
    expect([...fake.shown.keys()]).toEqual(["w1", "w2", "w3"]);
    expect(fake.added).toHaveBeenCalledWith(HOME_BUTTON_ID, "w1");
    expect(fake.shown.get("w1")?.title).toBe("Spacedock Review");
    // The first list call asks the daemon to stream workspace updates.
    expect(fake.list.mock.calls[0][0]).toMatchObject({ subscribe: {} });
    stop();
  });

  it("adds a button to a workspace created after the plugin started, once", async () => {
    const fake = fakeClient([page(["w1"])]);
    const stop = addHeaderButtons(fake.client, button);
    await settle();
    fake.send({ kind: "upsert", workspace: { id: "w-new" } });
    fake.send({ kind: "upsert", workspace: { id: "w-new" } }); // an update of the same workspace
    expect([...fake.shown.keys()]).toEqual(["w1", "w-new"]);
    expect(fake.added.mock.calls.filter(([, id]) => id === "w-new")).toHaveLength(1);
    stop();
  });

  it("removes the button of a workspace that goes away, and every button on cleanup", async () => {
    const fake = fakeClient([page(["w1", "w2"])]);
    const stop = addHeaderButtons(fake.client, button);
    await settle();
    fake.send({ kind: "remove", id: "w1" });
    expect([...fake.shown.keys()]).toEqual(["w2"]);
    stop();
    expect(fake.shown.size).toBe(0);
    expect(fake.release).toHaveBeenCalled();
    fake.send({ kind: "upsert", workspace: { id: "w3" } }); // no longer followed
    expect(fake.shown.size).toBe(0);
  });

  it("adds nothing when cleanup comes before the list answers", async () => {
    const fake = fakeClient([page(["w1"])]);
    const stop = addHeaderButtons(fake.client, button);
    stop();
    await settle();
    expect(fake.shown.size).toBe(0);
    expect(fake.release).toHaveBeenCalled();
  });
});

/** A layout with one main pane (the chat) and, optionally, open tabs in a side pane beside it. */
function fakeLayout(tabs: { id: string; panelId: string }[] = []) {
  let next = 1;
  const side = { id: "side-1", kind: "main", tabIds: tabs.map((tab) => tab.id), activeTabId: null };
  return {
    get: () =>
      ({ panes: [{ id: "main-1", kind: "main", tabIds: [], activeTabId: null }, ...(tabs.length ? [side] : [])], tabs }) as never,
    open: vi.fn(() => ({ tabId: `new-${next++}`, paneId: "main-1" })),
    focus: vi.fn(),
  };
}

const fresh = (): TabFollow => ({ history: [], shared: true, seen: 0 });
/** What the tab `tabId`, mounted at `mountedAt`, does with the workspace's latest request. */
const step = (
  state: TabFollow,
  requested: ReviewRequest | null,
  mountedAt: number,
  sharedTabs = 0,
  tabId = "t-other",
) => nextTabState(state, requested, { tabId, mountedAt, sharedTabs, claim: claimRequest });

describe("case 2: the button opens Home in a new tab of the main pane", () => {
  it("opens a new Review tab in the first main pane, not beside", () => {
    const layout = fakeLayout();
    openHome(layout, "w-home-1");
    expect(layout.open).toHaveBeenCalledWith(
      { panelId: "review" },
      { placement: { type: "pane", paneId: "main-1" }, intent: "new" },
    );
  });

  it("the new tab shows Home even when a review is pending for the workspace", () => {
    const pendingReview: ReviewRequest = { id: 9_001, shareUrl: "https://review.spacedock.md/r/demo", at: 900, mode: "shared" };
    // Without an explicit Home request, a fresh tab adopts the pending review (the old behaviour).
    expect(step(fresh(), pendingReview, 1_000)?.history).toEqual(["https://review.spacedock.md/r/demo"]);
    // The header button asks for Home for the tab it opened, so that tab claims it.
    const home: ReviewRequest = { id: 9_002, shareUrl: "", at: 1_000, mode: "home", tabId: "t-home" };
    const state = step(fresh(), home, 1_010, 0, "t-home");
    expect(state).toEqual({ history: [""], shared: false, seen: 1_000, own: true });
    // Another tab, mounted just as late, cannot claim it.
    expect(step(fresh(), home, 1_010, 0, "t-late")).toBeNull();
  });

  it("openHome makes Home the workspace's latest request, over a pending review", () => {
    requestReview("w-home-2", "https://review.spacedock.md/r/demo");
    openHome(fakeLayout(), "w-home-2");
    expect(latestRequest("w-home-2")).toMatchObject({ shareUrl: "", mode: "home", tabId: "new-1" });
  });

  it("a side tab that mounted 20 ms before the press cannot take Home; the new tab does", () => {
    const at = Date.now();
    // A card opened a side tab just before the press; it has adopted the card's review.
    const card = "https://review.spacedock.md/r/demo-card";
    const side: TabFollow = { history: [card], shared: true, seen: at - 30 };
    const layout = fakeLayout();
    layout.open.mockReturnValueOnce({ tabId: "t-center", paneId: "main-1" });
    openHome(layout, "w-home-f1");
    const home = latestRequest("w-home-f1");
    // The side tab sees the Home request first and keeps its review.
    expect(step(side, home, at - 20, 1, "t-side")).toBeNull();
    // The new center tab takes Home and becomes a Home tab, not a shared one.
    const center = step(fresh(), home, at + 5, 1, "t-center");
    expect(center).toEqual({ history: [""], shared: false, seen: home?.at, own: true });
    // The next card's review goes to the side tab, never to the center tab.
    requestReview("w-home-f1", "https://review.spacedock.md/r/next");
    const next = latestRequest("w-home-f1");
    expect(step(center!, next, at + 5, 1, "t-center")).toBeNull();
    expect(step(side, next, at - 20, 1, "t-side")?.history.at(-1)).toBe("https://review.spacedock.md/r/next");
  });

  it("a tab open before the press keeps what it shows", () => {
    const home: ReviewRequest = { id: 9_003, shareUrl: "", at: 2_000, mode: "home", tabId: "t-new" };
    const sideTab: TabFollow = { history: ["https://review.spacedock.md/r/demo"], shared: true, seen: 1_500 };
    expect(step(sideTab, home, 1_000, 1)).toBeNull();
  });

  it("the Home tab never takes a review a card opens", () => {
    const homeTab: TabFollow = { history: [""], shared: false, seen: 1_000, own: true };
    const card: ReviewRequest = { id: 9_004, shareUrl: "https://review.spacedock.md/r/demo", at: 3_000, mode: "shared" };
    expect(step(homeTab, card, 900, 0)).toBeNull();
  });
});

describe("case 3: a card still opens its review in the side pane", () => {
  it("with no Home tab open, it makes the same call as before: reveal the Review tab beside", () => {
    const layout = fakeLayout([{ id: "t-side", panelId: "spacedock-review/review" }]);
    openReviewBeside(layout, "w-card-1", "https://review.spacedock.md/r/demo");
    expect(layout.open).toHaveBeenCalledWith({ panelId: "review" }, { placement: { type: "beside" } });
    expect(layout.focus).not.toHaveBeenCalled();
  });

  it("the shared side tab takes the card's review", () => {
    const card: ReviewRequest = { id: 9_005, shareUrl: "https://review.spacedock.md/r/demo", at: 3_000, mode: "shared" };
    expect(step(fresh(), card, 100, 1)).toEqual({
      history: ["https://review.spacedock.md/r/demo"],
      shared: true,
      seen: 3_000,
    });
  });

  it("with a Home tab open, it focuses the side Review tab, not the Home tab", () => {
    const setup = fakeLayout();
    openHome(setup, "w-card-2"); // marks new-1 as the Home tab
    const layout = fakeLayout([
      { id: "new-1", panelId: "spacedock-review/review" },
      { id: "t-side", panelId: "spacedock-review/review" },
    ]);
    openReviewBeside(layout, "w-card-2", "https://review.spacedock.md/r/demo");
    expect(layout.focus).toHaveBeenCalledWith("t-side");
    expect(layout.open).not.toHaveBeenCalled();
  });

  it("with a Home tab, a reader and a shared tab open, it focuses the tab that shows the card's review", () => {
    const setup = fakeLayout();
    setup.open.mockReturnValueOnce({ tabId: "home-v1", paneId: "main-1" });
    openHome(setup, "w-card-4");
    // The shared tab is mounted; the side-by-side reader (shared: false) is listed before it.
    const unregister = registerSharedTab("w-card-4", "t-shared");
    const layout = fakeLayout([
      { id: "home-v1", panelId: "spacedock-review/review" },
      { id: "t-reader", panelId: "spacedock-review/review" },
      { id: "t-shared", panelId: "spacedock-review/review" },
    ]);
    const demo = "https://review.spacedock.md/r/demo-card";
    openReviewBeside(layout, "w-card-4", demo);
    expect(layout.focus).toHaveBeenCalledTimes(1);
    const focused = layout.focus.mock.calls[0][0];
    // Neither side tab is focused, so the first in pane order (here, list order) is chosen: the reader.
    expect(focused).toBe("t-reader");
    // What each tab does with the card's request: only the focused tab shows the card's review.
    const card = latestRequest("w-card-4");
    const reader: TabFollow = { history: ["https://review.spacedock.md/r/older"], shared: false, seen: 0 };
    const shared: TabFollow = { history: ["https://review.spacedock.md/r/older"], shared: true, seen: 0 };
    expect(step(shared, card, 0, sharedTabCount("w-card-4"), "t-shared")).toBeNull();
    expect(step(reader, card, 0, sharedTabCount("w-card-4"), "t-reader")?.history.at(-1)).toBe(demo);
    unregister();
  });

  it("with only a Home tab open, it opens a new Review tab beside", () => {
    const setup = fakeLayout();
    setup.open.mockReturnValueOnce({ tabId: "home-only", paneId: "main-1" });
    openHome(setup, "w-card-3");
    const layout = fakeLayout([{ id: "home-only", panelId: "spacedock-review/review" }]);
    openReviewBeside(layout, "w-card-3", "https://review.spacedock.md/r/demo");
    expect(layout.open).toHaveBeenCalledWith({ panelId: "review" }, { placement: { type: "beside" }, intent: "new" });
  });
});
