// Where a Review tab opens. A card, a link or /review opens the review in the side pane, as always
// (with a Home tab open, the request names the side tab that must take it); the header button opens
// Home in a new tab of the workspace's main area.
import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { isOwnTab, isSharedTab, markOwnTab, requestHome, requestReview, sharedTabCount } from "./pending";

export const PLUGIN_ID = "spacedock-review";
export const REVIEW_PANEL_ID = "review";

type Layout = Pick<PluginWorkspaceLayout, "get" | "open" | "focus">;

/**
 * Opens Home in a new Review tab in the workspace's first main pane. Home is asked for explicitly, for
 * that tab's id, so the new tab does not keep a review that is pending for the workspace.
 */
export function openHome(layout: Layout, workspaceId: string): void {
  const main = layout.get().panes.find((pane) => pane.kind === "main");
  const { tabId } = layout.open(
    { panelId: REVIEW_PANEL_ID },
    { placement: main ? { type: "pane", paneId: main.id } : { type: "focused" }, intent: "new" },
  );
  markOwnTab(tabId);
  // Bound to the new tab's id, so no other tab, however recently it mounted, can take Home.
  requestHome(workspaceId, tabId);
}

/**
 * Opens a review in the side pane. With no Home tab open this is the call it always was. With one, the
 * review goes to a Review tab in a side pane, never to the Home tab or to a tab moved into the center:
 * the request names that tab, so only it takes the review. Of several side tabs, the shared one is
 * preferred, then the focused one, then the first in pane order; with none, a new tab opens beside.
 */
export function openReviewBeside(
  layout: Layout,
  workspaceId: string,
  shareUrl: string,
  panelId: string = REVIEW_PANEL_ID,
): void {
  const state = layout.get();
  const qualified = `${PLUGIN_ID}/${panelId}`;
  const reviewTabs = state.tabs.filter((tab) => tab.panelId === qualified);
  if (!reviewTabs.some((tab) => isOwnTab(tab.id))) {
    requestReview(workspaceId, shareUrl);
    layout.open({ panelId }, { placement: { type: "beside" } });
    return;
  }
  // The center is the first main pane, where openHome puts Home; every other pane is a side pane.
  const center = state.panes.find((pane) => pane.kind === "main")?.id;
  const side = reviewTabs.filter((tab) => !isOwnTab(tab.id) && (tab.paneId ?? undefined) !== center);
  const target = pickSideTab(state, side);
  if (!target) {
    const { tabId } = layout.open({ panelId }, { placement: { type: "beside" }, intent: "new" });
    requestReview(workspaceId, shareUrl, "new", tabId);
    return;
  }
  // The one mounted shared tab takes an ordinary request anyway. Any other tab needs the request named;
  // a tab that is not the shared one reads side by side, as a tab opened beside for a card does.
  if (!isSharedTab(target.id)) requestReview(workspaceId, shareUrl, "new", target.id);
  else requestReview(workspaceId, shareUrl, "shared", sharedTabCount(workspaceId) === 1 ? undefined : target.id);
  layout.focus(target.id);
}

type LayoutTab = ReturnType<Layout["get"]>["tabs"][number];

/** The shared side tab, else the focused one, else the first in pane order. */
function pickSideTab(state: ReturnType<Layout["get"]>, side: LayoutTab[]): LayoutTab | undefined {
  const shared = side.filter((tab) => isSharedTab(tab.id));
  const pool = shared.length > 0 ? shared : side;
  const focused = pool.find((tab) => tab.id === state.focusedTabId);
  if (focused) return focused;
  const order = state.panes.flatMap((pane) => pane.tabIds);
  const rank = (tab: LayoutTab) => {
    const index = order.indexOf(tab.id);
    return index === -1 ? order.length + pool.indexOf(tab) : index;
  };
  return [...pool].sort((a, b) => rank(a) - rank(b))[0];
}
