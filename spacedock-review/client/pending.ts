// Paseo 0.19 workspace panels take no params, so the share link a card, a link or /review opens is
// handed to the workspace's Review tabs through this client-side store.
//
// One shared Review tab takes every ordinary request. A request made with "new" opens a second tab
// for side-by-side reading; only a tab that mounted after the request may claim it, and only once.
// A "home" request is claimed the same way and opens Home in a tab of its own (the header button's
// tab in the main area), which never takes an ordinary request.
import { useSyncExternalStore } from "react";

export interface ReviewRequest {
  id: number;
  shareUrl: string;
  at: number;
  mode: "shared" | "new" | "home";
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
const claimed = new Set<number>();
const sharedTabs = new Map<string, number>();
const ownTabs = new Set<string>();
const sharedTabIds = new Set<string>();
const listeners = new Set<() => void>();
let nextId = 1;

export function requestReview(workspaceId: string, shareUrl: string, mode: ReviewRequest["mode"] = "shared"): void {
  latest.set(workspaceId, { id: nextId++, shareUrl, at: Date.now(), mode });
  for (const listener of listeners) listener();
}

/** True for the first tab to claim a request. */
export function claimRequest(id: number): boolean {
  if (claimed.has(id)) return false;
  claimed.add(id);
  return true;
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

export function sharedTabCount(workspaceId: string): number {
  return sharedTabs.get(workspaceId) ?? 0;
}

export function usePendingReview(workspaceId: string): ReviewRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => latestRequest(workspaceId),
  );
}

/** The workspace's latest request, as usePendingReview reads it. */
export function latestRequest(workspaceId: string): ReviewRequest | null {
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
 * What a tab does with the workspace's latest request: its new state, or null to ignore it.
 * `mountedAt` is when the tab mounted; `sharedTabs` how many shared tabs the workspace has open.
 */
export function nextTabState<T extends TabFollow>(
  state: T,
  requested: ReviewRequest | null,
  context: { mountedAt: number; sharedTabs: number; claim(id: number): boolean },
): T | null {
  if (!requested || requested.at <= state.seen) return null;
  if (requested.mode !== "shared") {
    // A side tab or a Home tab: only the tab Paseo just opened for it takes it.
    if (context.mountedAt < requested.at - 50 || !context.claim(requested.id)) return null;
    const own = requested.mode === "home" ? { own: true } : {};
    return { ...state, history: [requested.shareUrl], shared: false, seen: requested.at, ...own };
  }
  if (state.own) return null;
  if (!state.shared && context.sharedTabs > 0) return null;
  const history =
    state.history.at(-1) === requested.shareUrl ? state.history : [...state.history, requested.shareUrl].slice(-30);
  return { ...state, history, shared: true, seen: requested.at };
}
