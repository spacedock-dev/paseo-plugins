// Paseo 0.19 workspace panels take no params, so the share link a card, a link or /review opens is
// handed to the workspace's Review tabs through this client-side store.
//
// One shared Review tab takes every ordinary request. A request made with "new" opens a second tab
// for side-by-side reading; only a tab that mounted after the request may claim it, and only once.
// A "home" request names the tab the header button opened, and only that tab takes it: it shows Home
// in a tab of its own in the main area, which never takes an ordinary request. While Home is open, a
// card's request names the side tab that must take it too, whenever that tab mounted; no other tab does.
// A named request is taken once, by its claim, and not by time: the time check is the ordinary
// requests' own. The newest Home request waits for its tab apart from the latest request, so a card
// pressed before Home mounts does not replace it; a newer Home request does, as before.
import { useSyncExternalStore } from "react";

export interface ReviewRequest {
  id: number;
  shareUrl: string;
  at: number;
  mode: "shared" | "new" | "home";
  /**
   * For "home": the layout tab the header button opened. For "shared" or "new", the side tab a card's
   * review goes to while Home is open. Only that tab takes the request.
   */
  tabId?: string;
}

/** The part of a Review tab's state that requests change. */
export interface TabFollow {
  history: string[];
  shared: boolean;
  seen: number;
  /** A tab the header button opened on Home: it only follows its own navigation. */
  own?: boolean;
}

const latest = new Map<string, ReviewRequest>();
/** Each workspace's newest Home request, until the tab it names claims it (claimRequest drops it). */
const homeRequests = new Map<string, ReviewRequest>();
const claimed = new Set<number>();
const sharedTabs = new Map<string, number>();
const ownTabs = new Set<string>();
const sharedTabIds = new Set<string>();
/** Per tab: the id of the newest ordinary request it took (see ordinaryTakenBy). */
const ordinaryTaken = new Map<string, number>();
const listeners = new Set<() => void>();
let nextId = 1;

/** Makes `shareUrl` the workspace's latest request and returns its id. With `tabId`, only that tab takes it. */
export function requestReview(
  workspaceId: string,
  shareUrl: string,
  mode: "shared" | "new" = "shared",
  tabId?: string,
): number {
  const id = nextId++;
  latest.set(workspaceId, { id, shareUrl, at: Date.now(), mode, ...(tabId ? { tabId } : {}) });
  for (const listener of listeners) listener();
  return id;
}

/** Asks the tab `tabId`, just opened by the header button, to show Home. */
export function requestHome(workspaceId: string, tabId: string): void {
  const home: ReviewRequest = { id: nextId++, shareUrl: "", at: Date.now(), mode: "home", tabId };
  latest.set(workspaceId, home);
  homeRequests.set(workspaceId, home);
  for (const listener of listeners) listener();
}

/** True for the first tab to claim a request. A claimed Home request stops waiting for its tab. */
export function claimRequest(id: number): boolean {
  if (claimed.has(id)) return false;
  claimed.add(id);
  for (const [workspaceId, home] of homeRequests) if (home.id === id) homeRequests.delete(workspaceId);
  return true;
}

/** True once a tab has claimed the request `id`. */
export function isClaimed(id: number): boolean {
  return claimed.has(id);
}

/** Counts the workspace's shared tabs, so a side tab takes ordinary requests when none is open. */
export function registerSharedTab(workspaceId: string, tabId?: string): () => void {
  sharedTabs.set(workspaceId, (sharedTabs.get(workspaceId) ?? 0) + 1);
  if (tabId) sharedTabIds.add(tabId);
  return () => {
    sharedTabs.set(workspaceId, Math.max(0, (sharedTabs.get(workspaceId) ?? 1) - 1));
    if (tabId) sharedTabIds.delete(tabId);
  };
}

/** True for a mounted shared tab: the tab an ordinary request goes to. */
export function isSharedTab(tabId: string): boolean {
  return sharedTabIds.has(tabId);
}

/** The id of the newest ordinary (unnamed "shared") request the tab `tabId` took, if any. */
export function ordinaryTakenBy(tabId: string): number | undefined {
  return ordinaryTaken.get(tabId);
}

export function sharedTabCount(workspaceId: string): number {
  return sharedTabs.get(workspaceId) ?? 0;
}

export function usePendingReview(workspaceId: string, tabId?: string): ReviewRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => latestRequest(workspaceId, tabId),
  );
}

/**
 * The request the tab `tabId` follows, as usePendingReview reads it: the workspace's newest Home
 * request when it names that tab and is not claimed yet, otherwise the workspace's latest request.
 */
export function latestRequest(workspaceId: string, tabId?: string): ReviewRequest | null {
  const home = homeRequests.get(workspaceId);
  if (home && tabId !== undefined && home.tabId === tabId) return home;
  return latest.get(workspaceId) ?? null;
}

/** Marks a layout tab as an own (Home) tab, so a card's open leaves it alone. */
export function markOwnTab(tabId: string): void {
  ownTabs.add(tabId);
}

export function isOwnTab(tabId: string): boolean {
  return ownTabs.has(tabId);
}

/**
 * What a tab does with the workspace's latest request: its new state, or null to ignore it. An
 * ordinary request the tab takes is recorded for ordinaryTakenBy.
 * `tabId` is the tab's layout id, `mountedAt` when it mounted; `sharedTabs` how many shared tabs the
 * workspace has open.
 */
export function nextTabState<T extends TabFollow>(
  state: T,
  requested: ReviewRequest | null,
  context: { tabId: string; mountedAt: number; sharedTabs: number; claim(id: number): boolean },
): T | null {
  if (!requested) return null;
  if (requested.mode !== "home" && requested.tabId !== undefined) {
    // Named by a card while Home is open: that tab alone, whenever it mounted, and once, by its claim
    // rather than its time. "new" makes it a side-by-side tab, as a new beside tab is; "shared" keeps
    // the role the tab has: the shared tab stays shared and a side-by-side reader stays a reader.
    if (requested.tabId !== context.tabId || state.own || !context.claim(requested.id)) return null;
    const shared = requested.mode === "shared" && state.shared;
    const seen = Math.max(state.seen, requested.at);
    return { ...state, history: follow(state.history, requested.shareUrl), shared, seen };
  }
  if (requested.at <= state.seen) return null;
  if (requested.mode === "home") {
    // Only the tab the header button opened, by its id, whenever it mounted.
    if (requested.tabId !== context.tabId || !context.claim(requested.id)) return null;
    return { ...state, history: [requested.shareUrl], shared: false, seen: requested.at, own: true };
  }
  if (requested.mode === "new") {
    // A side tab: only the tab Paseo just opened for it takes it.
    if (context.mountedAt < requested.at - 50 || !context.claim(requested.id)) return null;
    return { ...state, history: [requested.shareUrl], shared: false, seen: requested.at };
  }
  if (state.own) return null;
  if (!state.shared && context.sharedTabs > 0) return null;
  ordinaryTaken.set(context.tabId, requested.id);
  return { ...state, history: follow(state.history, requested.shareUrl), shared: true, seen: requested.at };
}

/** `history` with `shareUrl` on top, unless it already is; at most 30 entries. */
function follow(history: string[], shareUrl: string): string[] {
  return history.at(-1) === shareUrl ? history : [...history, shareUrl].slice(-30);
}
