// How long ago a review was sent, in Review Web's words for its facts row.

/**
 * Review Web's relative time: "now" under a minute (its facts row reads "Sent now"), then whole
 * minutes, hours and days, rounded down; from 30 days on, the short date. Null when `iso` is not a
 * time.
 */
export function sentAgo(iso: string | null | undefined, now: number = Date.now()): string | null {
  if (typeof iso !== "string") return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
