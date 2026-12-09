// What the pairing card and Home's pairing block say and offer in each state. Kept free of React so the
// rules are tested on their own: "Get a new link" only once the last link has confirmed ended, and only
// "Check again" while it is not known whether this computer was paired.
import { DONE_STATES, ENDED_STATES, type PairView } from "../shared/pair";

export type PairAction = "open" | "cancel" | "again" | "check" | "home";

export interface PairDisplay {
  /** The main line. */
  status: string;
  tone: "brand" | "muted" | "good" | "bad";
  /** The code to show large, only while waiting. */
  code: string | null;
  hint: string | null;
  actions: PairAction[];
  /** "Get a new link" is shown but cannot be pressed yet (the service asked to wait). */
  againDisabled: boolean;
}

export const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

function minutesLeft(expiresAt: string | undefined, now: number): string | null {
  const at = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(at)) return null;
  const min = Math.ceil((at - now) / 60_000);
  return min <= 0 ? "Ends any moment" : `Ends in about ${min} min`;
}

function clock(iso: string | undefined): string | null {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

export function describePair(view: PairView, now: number = Date.now()): PairDisplay {
  const host = hostOf(view.origin);
  const base = { code: null, hint: null, againDisabled: false } as const;
  const ended = (status: string): PairDisplay => ({
    ...base,
    status,
    tone: "bad",
    actions: ["again"],
    againDisabled: view.retryAt ? Date.parse(view.retryAt) > now : false,
  });
  switch (view.state) {
    case "starting":
      return { ...base, status: "Getting a pairing code…", tone: "brand", actions: ["cancel"] };
    case "waiting":
      return {
        ...base,
        status: "Waiting for you to press Pair in the browser",
        tone: "brand",
        code: view.code ?? null,
        hint: [
          "Open the page, check it shows this same code, then press Pair.",
          minutesLeft(view.expiresAt, now),
        ]
          .filter(Boolean)
          .join(" "),
        actions: view.link ? ["open", "cancel"] : ["cancel"],
      };
    case "pending": {
      const until = clock(view.expiresAt);
      return {
        ...base,
        status: until
          ? `A pairing request is still open until ${until}. Finish it in the browser tab you opened, or wait.`
          : "A pairing request is still open. Finish it in the browser tab you opened, or wait.",
        tone: "muted",
        actions: ["check"],
      };
    }
    case "checking":
      return { ...base, status: "Not sure whether this computer was paired. Checking…", tone: "muted", actions: [] };
    case "uncertain":
      return {
        ...base,
        status: view.notice ?? "Not sure whether this computer was paired.",
        tone: "muted",
        hint: "Nothing new is started until a check says the last request has ended.",
        actions: ["check"],
      };
    case "paired":
      return {
        ...base,
        status: view.account ? `Paired as ${view.account} on ${host}` : `Paired with ${host}`,
        tone: "good",
        actions: ["home"],
      };
    case "already_paired":
      return {
        ...base,
        status: view.account
          ? `This computer is already paired with ${host} as ${view.account}.`
          : `This computer is already paired with ${host}.`,
        tone: "good",
        actions: ["home"],
      };
    case "expired":
      return ended("The code expired before Pair was pressed. Nothing was paired.");
    case "cancelled":
      return ended("Pairing was cancelled. Nothing was paired.");
    case "refused":
      return ended("Spacedock Review refused to start pairing. Nothing was paired.");
    case "ended":
      return ended(view.notice ?? "Nothing was paired.");
    case "unavailable":
      return { ...base, status: view.notice ?? "Pairing is not available on this computer.", tone: "bad", actions: [] };
  }
}

/** True when the state offers a new link: confirmed ended only. */
export function offersNewLink(view: PairView): boolean {
  return ENDED_STATES.has(view.state);
}

export function isDone(view: PairView): boolean {
  return DONE_STATES.has(view.state);
}

/**
 * "Open Spacedock Review to pair": opens the link in the person's own browser, only when it is an https
 * address on the session's origin. Returns whether it opened.
 */
export function openPairLink(view: PairView, open: (url: string) => Promise<void>): boolean {
  if (view.state !== "waiting" || !view.link) return false;
  let url: URL;
  try {
    url = new URL(view.link);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.origin !== view.origin) return false;
  void open(view.link).catch(() => {});
  return true;
}

/** Home's line about this computer: the paired origins, with the account each paired as when known. */
export function pairedLine(paired: readonly string[], accounts: ReadonlyArray<{ origin: string; email: string }>): string {
  if (paired.length === 0) return "This computer is not paired yet · showing reviews opened in Paseo";
  const parts = paired.map((origin) => {
    const email = accounts.find((a) => a.origin === origin)?.email;
    return email ? `${hostOf(origin)} as ${email}` : hostOf(origin);
  });
  return `This computer · paired with ${parts.join(", ")}`;
}

/** Milliseconds until a disabled "Get a new link" can be pressed, or null when nothing waits. */
export function retryDelay(view: PairView, now: number = Date.now()): number | null {
  if (!ENDED_STATES.has(view.state) || !view.retryAt) return null;
  const at = Date.parse(view.retryAt);
  return Number.isNaN(at) || at <= now ? null : at - now;
}

/** setTimeout's longest delay (about 24.8 days); a longer wait is armed in steps of at most this. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** The delay to arm for a redraw after `wait` ms: just past it, in a step setTimeout can hold. */
export function timerStep(wait: number): number {
  return Math.min(wait + 50, MAX_TIMER_MS);
}

/**
 * The session a pairing block shows: the one it was given, or the one it followed after "Get a new link".
 * When the given session changes (Home's current pairing moved to another one), it starts over from it.
 */
export function blockSession(
  followed: { given: string; id: string },
  given: string,
): { given: string; id: string } {
  return followed.given === given ? followed : { given, id: given };
}
