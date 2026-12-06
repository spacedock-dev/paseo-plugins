// Paseo 0.19 workspace panels take no params, so the share link a card, a link or /review opens is
// handed to the workspace's Review tabs through this client-side store.
//
// One shared Review tab takes every ordinary request. A request made with "new" opens a second tab
// for side-by-side reading; only a tab that mounted after the request may claim it, and only once.
import { useSyncExternalStore } from "react";

export interface ReviewRequest {
  id: number;
  shareUrl: string;
  at: number;
  mode: "shared" | "new";
}

const latest = new Map<string, ReviewRequest>();
const claimed = new Set<number>();
const sharedTabs = new Map<string, number>();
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
export function registerSharedTab(workspaceId: string): () => void {
  sharedTabs.set(workspaceId, (sharedTabs.get(workspaceId) ?? 0) + 1);
  return () => sharedTabs.set(workspaceId, Math.max(0, (sharedTabs.get(workspaceId) ?? 1) - 1));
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
    () => latest.get(workspaceId) ?? null,
  );
}
