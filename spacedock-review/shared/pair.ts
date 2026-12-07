// Pairing this computer with a Spacedock Review service, from a card in the chat or from Home.
// The pairing code and link travel only on `pair.watch`, from the plugin's daemon side to the person's
// Paseo app. They are never in a tool result, a timeline row, a log or a file.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Timeline row kind of the card the `spacedock_review_pair` agent tool appends. */
export const PAIR_CARD_KIND = "spacedock-review-pair";

/** The row holds this and nothing else: a random session id (not the code) and the origin. */
export const pairCardSchema = z.object({ sessionId: z.string(), origin: z.string() });
export type PairCardData = z.output<typeof pairCardSchema>;

export const PAIR_STATES = [
  "starting",
  "waiting",
  "pending",
  "checking",
  "uncertain",
  "paired",
  "already_paired",
  "expired",
  "cancelled",
  "refused",
  "ended",
  "unavailable",
] as const;
export type PairState = (typeof PAIR_STATES)[number];

/** Confirmed ended: nothing was paired and nothing is pending. Only these offer a new link. */
export const ENDED_STATES: ReadonlySet<PairState> = new Set(["expired", "cancelled", "refused", "ended"]);
/** Done: this computer is paired. */
export const DONE_STATES: ReadonlySet<PairState> = new Set(["paired", "already_paired"]);

export const pairView = z.object({
  sessionId: z.string(),
  origin: z.string(),
  state: z.enum(PAIR_STATES),
  /** Present only while the state is `waiting`. */
  code: z.string().optional(),
  /** Present only while the state is `waiting`. Never shown as text; only opened by the button. */
  link: z.string().optional(),
  expiresAt: z.string().optional(),
  account: z.string().optional(),
  /** The plugin's own words for this state, when the default line would not fit. */
  notice: z.string().optional(),
  /** "Get a new link" stays disabled until then (a refusal with a retry time). */
  retryAt: z.string().optional(),
  /** Set when a new session replaced this one: cards follow it. */
  nextSessionId: z.string().optional(),
});
export type PairView = z.output<typeof pairView>;

export const pairStartRpc = defineRpc({
  name: "pair.start",
  input: z.object({ origin: z.string().optional() }),
  output: z.object({ sessionId: z.string(), origin: z.string(), reused: z.boolean() }),
});

export const pairWatchSubscription = defineSubscription({
  name: "pair.watch",
  input: z.object({ sessionId: z.string(), origin: z.string() }),
  event: pairView,
});

const stateOnly = z.object({ state: z.enum(PAIR_STATES) });
export const pairCancelRpc = defineRpc({ name: "pair.cancel", input: z.object({ sessionId: z.string() }), output: stateOnly });
/** Read-only: it never starts a pairing. */
export const pairCheckRpc = defineRpc({ name: "pair.check", input: z.object({ sessionId: z.string() }), output: stateOnly });
/** Refused unless the session is confirmed ended. */
export const pairAgainRpc = defineRpc({
  name: "pair.again",
  input: z.object({ sessionId: z.string() }),
  output: z.object({ sessionId: z.string() }),
});

const overviewEvent = z.object({
  /** Accounts this daemon saw a pairing finish as, by origin. Holds no code and no link. */
  accounts: z.array(z.object({ origin: z.string(), email: z.string() })),
  /** The latest session, for Home's live block. */
  current: z.object({ sessionId: z.string(), origin: z.string() }).nullable(),
});
export type PairOverview = z.output<typeof overviewEvent>;

export const pairOverviewSubscription = defineSubscription({
  name: "pair.overview",
  input: z.object({}),
  event: overviewEvent,
});
