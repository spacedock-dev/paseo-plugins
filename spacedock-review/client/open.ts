// Where a Review tab opens. A card, a link or /review opens the review in the side pane, as always
// (with a Home tab open, the request names the side tab that must take it); the header button opens
// Home in a new tab of the workspace's main area.
import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { isClaimed, isOwnTab, markOwnTab, requestHome, requestReview } from "./pending";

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
 * the request names that tab, so only it takes the review. Of several side tabs, the focused one,
 * else the first in pane order; with none, a new tab opens beside.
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
  const openIds = new Set(state.tabs.map((tab) => tab.id));
  for (const tabId of awaitingFirst.keys()) if (!openIds.has(tabId)) awaitingFirst.delete(tabId);
  if (!reviewTabs.some((tab) => isOwnTab(tab.id))) {
    requestReview(workspaceId, shareUrl);
    layout.open({ panelId }, { placement: { type: "beside" } });
    return;
  }
  // The center is the first main pane, where openHome puts Home. Side tabs are the Review tabs listed in
  // the other visible main panes, in pane order: a tab in a hidden Explorer or shown over the workspace
  // on a phone is not one, so a card never lands where it cannot be seen.
  const sidePanes = state.panes.filter((pane) => pane.kind === "main").slice(1);
  const review = new Set(reviewTabs.filter((tab) => !isOwnTab(tab.id)).map((tab) => tab.id));
  const side = sidePanes.flatMap((pane) => pane.tabIds).filter((tabId) => review.has(tabId));
  const target = side.find((tabId) => tabId === state.focusedTabId) ?? side[0];
  if (!target) {
    const { tabId } = layout.open({ panelId }, { placement: { type: "beside" }, intent: "new" });
    awaitingFirst.set(tabId, requestReview(workspaceId, shareUrl, "new", tabId));
    return;
  }
  // Named, so no other tab takes it. A tab opened beside for a card reads side by side ("new") until
  // it has taken its first review; after that, and for any other tab, it keeps the role it has,
  // persisted or not yet mounted ("shared"), even when it became the shared tab while Home was closed.
  const pending = awaitingFirst.get(target);
  if (pending !== undefined && isClaimed(pending)) awaitingFirst.delete(target);
  if (awaitingFirst.has(target)) awaitingFirst.set(target, requestReview(workspaceId, shareUrl, "new", target));
  else requestReview(workspaceId, shareUrl, "shared", target);
  layout.focus(target);
}

/**
 * Tabs this client opened beside for a card that have not taken a review yet, with the id of the
 * latest request named to them. A closed tab is dropped on the next card.
 */
const awaitingFirst = new Map<string, number>();
