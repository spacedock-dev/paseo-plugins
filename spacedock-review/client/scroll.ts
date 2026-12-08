/**
 * Keeping the selected passage in view. The comment composer sits below the panel's ScrollView, so
 * opening it shrinks the viewport from the bottom; these pure helpers decide where to scroll and
 * which passage stays selected, so the panel only measures and applies them.
 */

/** Where a passage sits in the ScrollView's content, and what the ScrollView shows of it. */
export interface ScrollFrame {
  /** Top of the passage, from the top of the scroll content. */
  blockY: number;
  /** Height of the passage, the comments under it included. */
  blockHeight: number;
  /** Height of the visible area: the ScrollView's own height, already short of the composer. */
  viewportHeight: number;
  /** Current scroll offset. */
  offset: number;
  /** Room to leave below the passage's bottom edge. */
  margin: number;
}

/**
 * The offset that brings the passage, its comments included, into view, or null when nothing should
 * move.
 * - A passage that is fully visible never moves, however little room is left around it.
 * - A passage that fits but is cut off below scrolls down until its bottom shows; one cut off above
 *   (or entirely above, as after a long thread above it closed) scrolls up until its top shows.
 *   Either way `margin` is left beside the edge brought in, but never so much that the other edge is cut.
 * - A passage taller than the view shows its top, unless it already fills the whole view.
 */
export function revealOffset({ blockY, blockHeight, viewportHeight, offset, margin }: ScrollFrame): number | null {
  if (viewportHeight <= 0 || blockHeight <= 0) return null;
  const top = blockY;
  const bottom = blockY + blockHeight;
  const viewBottom = offset + viewportHeight;
  if (top >= offset && bottom <= viewBottom) return null;
  if (blockHeight >= viewportHeight) {
    if (top <= offset && bottom >= viewBottom) return null;
    return Math.max(0, top);
  }
  const room = Math.min(margin, viewportHeight - blockHeight);
  if (top < offset) return Math.max(0, top - room);
  return Math.max(0, bottom + room - viewportHeight);
}

/**
 * Which passage is selected, and whether the composer is open on it. Every passage shows its comments
 * whether or not it is selected; the selected one is highlighted and scrolled back into view when it is
 * cut off (see revealOffset), and the composer is open only while writing.
 */
export type Focus = { key: string; composing: boolean } | null;

/** Tapping a passage's comment bubble: open the composer on it, or close it when already writing there. */
export function tapBubble(focus: Focus, key: string): Focus {
  if (focus?.key === key && focus.composing) return null;
  return { key, composing: true };
}

/** Whether `key` is the passage being written on now. */
export function isComposing(focus: Focus, key: string): boolean {
  return focus?.key === key && focus.composing;
}

/**
 * After a comment on `sentKey` is sent: when that passage is still the one being written on, close
 * the composer but keep the passage selected, so it is still the one scrolled back into view (see
 * revealOffset) with its comments, the new one included. When the reader has moved on to another
 * passage meanwhile, leave that one as it is.
 */
export function afterSend(focus: Focus, sentKey: string): Focus {
  return isComposing(focus, sentKey) ? { key: sentKey, composing: false } : focus;
}
