// Where a Review tab opens. A card, a link or /review opens the review in the side pane, as always;
// the header button opens Home in a new tab of the workspace's main area.
import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { isOwnTab, isSharedTab, markOwnTab, requestHome, requestReview } from "./pending";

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
 * Opens a review in the side pane. With no Home tab open this is the call it always was; with one, the
 * review goes to another Review tab, or a new one beside, never to the Home tab.
 */
export function openReviewBeside(
  layout: Layout,
  workspaceId: string,
  shareUrl: string,
  panelId: string = REVIEW_PANEL_ID,
): void {
  requestReview(workspaceId, shareUrl);
  const qualified = `${PLUGIN_ID}/${panelId}`;
  const reviewTabs = layout.get().tabs.filter((tab) => tab.panelId === qualified);
  if (!reviewTabs.some((tab) => isOwnTab(tab.id))) {
    layout.open({ panelId }, { placement: { type: "beside" } });
    return;
  }
  // Focus the tab that takes the request: a shared tab when one is open (a side-by-side reader ignores
  // the request then), otherwise the first other Review tab, which takes it as a shared tab would.
  const others = reviewTabs.filter((tab) => !isOwnTab(tab.id));
  const other = others.find((tab) => isSharedTab(tab.id)) ?? others[0];
  if (other) layout.focus(other.id);
  else layout.open({ panelId }, { placement: { type: "beside" }, intent: "new" });
}
