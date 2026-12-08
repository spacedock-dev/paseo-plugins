// Where a Review tab opens. A card, a link or /review opens the review in the side pane, as always
// (with a Home tab open, the request names the side tab that must take it); the header button opens
// Home in a new tab of the workspace's main area.
import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import {
  isClaimed,
  isOwnTab,
  isSharedTab,
  markOwnTab,
  requestHome,
  requestReview,
  sharedTabCount,
} from "./pending";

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
  let awaitingFirst = awaitingFirstByWorkspace.get(workspaceId);
  if (!awaitingFirst) awaitingFirstByWorkspace.set(workspaceId, (awaitingFirst = new Map()));
  for (const tabId of awaitingFirst.keys()) if (!openIds.has(tabId)) awaitingFirst.delete(tabId);
  if (!reviewTabs.some((tab) => isOwnTab(tab.id))) {
    // An ordinary request replaces the one each waiting beside tab here was named; which tab takes it is
    // only known later, so each intent is marked replaced rather than dropped.
    for (const intent of awaitingFirst.values()) intent.replaced = true;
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
    awaitingFirst.set(tabId, { id: requestReview(workspaceId, shareUrl, "new", tabId), replaced: false });
    return;
  }
  // Named, so no other tab takes it. A tab opened beside for a card is asked to read side by side
  // ("new") while its first-delivery intent is outstanding. The intent ends when the tab has claimed
  // the request last named to it, or when that request was replaced by a card pressed with Home closed
  // and the tab is now the workspace's only mounted shared tab. Registration does not show whether the
  // tab took that card's request, only that it is shared; with another shared tab open, or not mounted
  // or not shared, the intent stays. Every other tab, mounted or not yet, is asked to keep the role it
  // has ("shared" names the request, not the role): a shared tab stays shared, a reader stays a reader.
  const intent = awaitingFirst.get(target);
  const soleShared = isSharedTab(target) && sharedTabCount(workspaceId) === 1;
  if (intent && (isClaimed(intent.id) || (intent.replaced && soleShared))) awaitingFirst.delete(target);
  if (awaitingFirst.has(target)) {
    awaitingFirst.set(target, { id: requestReview(workspaceId, shareUrl, "new", target), replaced: false });
  } else requestReview(workspaceId, shareUrl, "shared", target);
  layout.focus(target);
}

/**
 * Per workspace: each tab this client opened beside for a card whose first-delivery intent is still
 * outstanding, with the id of the latest request named to it, and whether a card pressed there with
 * Home closed has since replaced that request. The intent can outlive the request it names. It is
 * dropped at the next card that names the tab once the tab has claimed that request, or once it was
 * replaced and the tab is the workspace's only mounted shared tab; and at its workspace's next card
 * once the tab is no longer open there. A card in one workspace never drops another's tabs.
 */
const awaitingFirstByWorkspace = new Map<string, Map<string, { id: number; replaced: boolean }>>();
