/**
 * Keeping the selected passage in view. The comment composer sits below the panel's ScrollView, so
 * opening it shrinks the viewport from the bottom; these pure helpers decide where to scroll and
 * which passage stays open, so the panel only measures and applies them.
 */

/** Where a passage sits in the ScrollView's content, and what the ScrollView shows of it. */
export interface ScrollFrame {
  /** Top of the passage, from the top of the scroll content. */
  blockY: number;
  /** Height of the passage, its open comments included. */
  blockHeight: number;
  /** Height of the visible area: the ScrollView's own height, already short of the composer. */
  viewportHeight: number;
  /** Current scroll offset. */
  offset: number;
  /** Room to leave below the passage's bottom edge. */
  margin: number;
}

/**
 * The offset that brings the passage's bottom (and the comments under it) into view with `margin`
 * below it, or null when its bottom is already visible and nothing should move. Only ever scrolls down, by the least needed.
 */
export function revealOffset({ blockY, blockHeight, viewportHeight, offset, margin }: ScrollFrame): number | null {
  if (viewportHeight <= 0 || blockHeight <= 0) return null;
  const bottom = blockY + blockHeight;
  // Fully visible, however little room is left below it: nothing moves.
  if (bottom <= offset + viewportHeight) return null;
  // Hidden: bring it in with the margin below it.
  return Math.max(0, bottom + margin - viewportHeight);
}

/**
 * Which passage is open, and whether the composer is open on it. An open passage shows its comments;
 * the composer is open only while writing.
 */
export type Focus = { key: string; composing: boolean } | null;

/** Tapping a passage's comment bubble: open the composer on it, or close it when already writing there. */
export function tapBubble(focus: Focus, key: string): Focus {
  if (focus?.key === key && focus.composing) return null;
  return { key, composing: true };
}

/** After a comment is sent: close the composer but keep the passage open, so its comments, the new one included, stay in view. */
export function afterSend(focus: Focus): Focus {
  return focus ? { key: focus.key, composing: false } : null;
}
