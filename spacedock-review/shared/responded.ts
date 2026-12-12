// The fixed message the chat card's "I've responded" button sends, shared so the agent's card
// instructions (server/card-tool.ts) name the same words the button (client/show-card.tsx) sends.

/** How the message starts: a plain word, never `!`, `/sh` or `/`, so the host reads it as a message. */
export const RESPONDED_PREFIX = "I've responded on Spacedock Review to";

/** The message, naming the review by title and share link. The title is quoted on one line. */
export function respondedMessage(title: string, shareUrl: string): string {
  const oneLine = title.replace(/\s+/g, " ").trim() || "Spacedock Review";
  return `${RESPONDED_PREFIX} "${oneLine}" (${shareUrl}). Please read my decision and comments on that link.`;
}
