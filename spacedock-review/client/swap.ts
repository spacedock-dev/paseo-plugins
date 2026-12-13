// What a panel shows when a snapshot arrives while it is open: the stored one first, then the fresh one,
// then later ones. Each panel keeps its own state, so two panels on one link can differ. Pure: the panel
// supplies whether the person has something unsent.
import type { ReviewSnapshot } from "../shared/review";
import type { Focus } from "./scroll";

export interface Swap {
  /** What is on screen. */
  shown: ReviewSnapshot | null;
  /** A newer version held back because the person has something unsent. */
  waiting: ReviewSnapshot | null;
  /** "Updated to vN", set when a new version replaced the shown one by itself. */
  updatedTo: number | null;
}

export const EMPTY_SWAP: Swap = { shown: null, waiting: null, updatedTo: null };

const newer = (a: ReviewSnapshot, b: ReviewSnapshot) => a.version > b.version;

/** True while a comment is being written or sent: a version change must not replace what is on screen. */
export function hasUnsent(focus: Focus, body: string, sending: boolean, quoteEdited = false): boolean {
  return sending || (Boolean(focus?.composing) && (body.trim() !== "" || quoteEdited));
}

/**
 * What the reader may see is never held back: a newer read that reports less access than the shown one
 * replaces the shown comments and access at once, whatever is unsent. The document stays.
 */
function narrowed(shown: ReviewSnapshot, incoming: ReviewSnapshot): ReviewSnapshot {
  if (!shown.publisherAccess || incoming.publisherAccess) return shown;
  return {
    ...shown,
    comments: incoming.comments,
    decision: incoming.decision,
    publisherAccess: incoming.publisherAccess,
    commentSource: incoming.commentSource,
    publisherReadError: incoming.publisherReadError,
    publisherIncomplete: incoming.publisherIncomplete,
    decideUrl: incoming.decideUrl,
    reviewerName: incoming.reviewerName,
  };
}

/** A snapshot arrived (stored or fresh). Older reads of the shown version, and older versions, are ignored. */
export function receive(state: Swap, incoming: ReviewSnapshot, unsent: boolean): Swap {
  const { shown } = state;
  if (!shown || incoming.shareUrl !== shown.shareUrl) return { shown: incoming, waiting: null, updatedTo: null };
  if (newer(incoming, shown)) {
    const held = state.waiting;
    const kept = unsent ? narrowed(shown, incoming) : shown;
    if (held && (incoming.version < held.version || (incoming.version === held.version && incoming.fetchedAt <= held.fetchedAt))) {
      return kept === shown ? state : { ...state, shown: kept };
    }
    if (unsent) return { ...state, shown: kept, waiting: incoming };
    return { shown: incoming, waiting: null, updatedTo: incoming.version };
  }
  if (incoming.version < shown.version || incoming.fetchedAt <= shown.fetchedAt) return state;
  // The same version: comments and the decision change in place, with no notice.
  return { ...state, shown: incoming };
}

/** The person finished or cancelled what was unsent: a version that waited now shows. */
export function settle(state: Swap, unsent: boolean): Swap {
  if (unsent || !state.waiting) return state;
  return { shown: state.waiting, waiting: null, updatedTo: state.waiting.version };
}

/** The person pressed "vN available": the waiting version shows, whatever is unsent. */
export function takeWaiting(state: Swap): Swap {
  if (!state.waiting) return state;
  return { shown: state.waiting, waiting: null, updatedTo: null };
}

/** The "Updated to vN" notice has been seen. */
export function dismissUpdated(state: Swap): Swap {
  return state.updatedTo === null ? state : { ...state, updatedTo: null };
}
