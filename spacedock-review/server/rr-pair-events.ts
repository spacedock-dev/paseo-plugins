// The one place that knows what `rr pair` prints and how it is called.
//
// PLACEHOLDERS. rr does not print JSON events yet. Every event name, field name and flag in this file is
// a placeholder chosen for the design, until rr fixes the real ones. Switching to the real rr means
// changing this file only: the rest of the plugin sees the `PairEvent` and `PairStatus` types below.
//
// Nothing here logs. A line's raw text never leaves this module: it is parsed into a typed event or
// dropped.

/** PLACEHOLDER event names, as `{"event": "<name>", ...}` on one line of rr's stdout. */
export const PAIR_EVENT_NAMES = {
  started: "pair.started",
  pending: "pair.pending",
  paired: "pair.paired",
  expired: "pair.expired",
  cancelled: "pair.cancelled",
  alreadyPaired: "pair.already_paired",
  refused: "pair.refused",
  unknown: "pair.outcome_unknown",
} as const;

/** PLACEHOLDER argv that starts a pairing and asks for JSON events, one per line. */
export function pairArgs(origin: string): string[] {
  return ["pair", "--relay-url", origin, "--json"];
}

/** PLACEHOLDER argv of the read-only status check. It never starts a pairing. */
export function statusArgs(origin: string): string[] {
  return ["pair", "--status", "--relay-url", origin, "--json"];
}

/** True when `args` would start a pairing (used by tests and as a guard before any run). */
export function startsPairing(args: readonly string[]): boolean {
  return args[0] === "pair" && !args.includes("--status");
}

export interface PairAccount {
  email: string;
  name: string | null;
}

/** What rr said, in the plugin's own terms. */
export type PairEvent =
  | { type: "started"; link: string; code: string; expiresAt: string | null }
  /** A request is pending and still usable. Link and code are there when rr re-emits them. */
  | { type: "pending"; link: string | null; code: string | null; expiresAt: string | null }
  | { type: "paired"; account: PairAccount | null }
  | { type: "expired" }
  | { type: "cancelled" }
  | { type: "already_paired"; account: PairAccount | null }
  /** Refused before anything was created at the service. */
  | { type: "refused"; retryAfterSeconds: number | null }
  /** rr itself does not know whether a request exists, or the event is not one this plugin knows. */
  | { type: "unknown" };

/** What the read-only status check found. */
export type PairStatus =
  | { state: "none" }
  | { state: "pending"; expiresAt: string | null; usable: boolean }
  | { state: "paired"; account: PairAccount | null };

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function accountOf(value: unknown): PairAccount | null {
  if (!value || typeof value !== "object") return null;
  const { email, name } = value as Record<string, unknown>;
  const e = str(email);
  return e ? { email: e, name: str(name) } : null;
}

function objectOf(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * One stdout line as an event. Null for a line that is not a JSON object (rr's human text, a blank line):
 * such lines are ignored. A JSON object with an event this plugin does not know is `unknown`.
 */
export function parsePairLine(line: string): PairEvent | null {
  const body = objectOf(line.trim());
  if (!body) return null;
  const N = PAIR_EVENT_NAMES;
  switch (body.event) {
    case N.started: {
      const link = str(body.link);
      const code = str(body.code);
      return link && code ? { type: "started", link, code, expiresAt: str(body.expires_at) } : { type: "unknown" };
    }
    case N.pending:
      return { type: "pending", link: str(body.link), code: str(body.code), expiresAt: str(body.expires_at) };
    case N.paired:
      return { type: "paired", account: accountOf(body.account) };
    case N.expired:
      return { type: "expired" };
    case N.cancelled:
      return { type: "cancelled" };
    case N.alreadyPaired:
      return { type: "already_paired", account: accountOf(body.account) };
    case N.refused: {
      // Only a refusal that says nothing was created counts as one; anything else is uncertain.
      if (body.created !== false) return { type: "unknown" };
      const retry = typeof body.retry_after === "number" && body.retry_after > 0 ? body.retry_after : null;
      return { type: "refused", retryAfterSeconds: retry };
    }
    default:
      return { type: "unknown" };
  }
}

/** The status check's stdout, or null when it cannot be read (then nothing is known). */
export function parsePairStatus(stdout: string): PairStatus | null {
  const line = stdout.split("\n").find((l) => l.trim().startsWith("{"));
  const body = line ? objectOf(line.trim()) : null;
  if (!body) return null;
  switch (body.state) {
    case "none":
      return { state: "none" };
    case "pending":
      return { state: "pending", expiresAt: str(body.expires_at), usable: body.usable !== false };
    case "paired":
      return { state: "paired", account: accountOf(body.account) };
    default:
      return null;
  }
}
