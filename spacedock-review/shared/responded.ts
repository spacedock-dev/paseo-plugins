// The fixed message the chat card's "I've responded" button sends, shared so the agent's card
// instructions (server/card-tool.ts) name the same words the button (client/show-card.tsx) sends.

/** How the message starts: a plain word, never `!`, `/sh` or `/`, so the host reads it as a message. */
export const RESPONDED_PREFIX = "I've responded on Spacedock Review to";

/**
 * The message, naming the review by title, the card's version when it has one, and share link. The
 * title is quoted on one line. The version tells a v1 card's press from a v2 card's for the same link.
 */
export function respondedMessage(title: string, shareUrl: string, version?: number | null): string {
  const oneLine = title.replace(/\s+/g, " ").trim() || "Spacedock Review";
  const named = typeof version === "number" && Number.isInteger(version) && version > 0 ? ` (version ${version})` : "";
  return `${RESPONDED_PREFIX} "${oneLine}"${named} (${shareUrl}). Please read my decision and comments on that link.`;
}
