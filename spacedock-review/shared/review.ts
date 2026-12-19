import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** The public Spacedock Review service. Its share links always count. */
export const REVIEW_ORIGIN = "https://review.spacedock.md";

/** The shape of a share address: `https://<host>/r/<shareId>`. The shape alone does not make a review link. */
export const SHARE_URL_PATTERN = /https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/r\/[A-Za-z0-9_-]{1,128}/g;

/** `origin` in the form `new URL(...).origin` gives (lower-case host, no default port), or null. */
export function normalOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The origins whose share links count: review.spacedock.md and every origin this computer holds a device credential for. */
export function allowedOrigins(paired: readonly string[]): Set<string> {
  const out = new Set([REVIEW_ORIGIN]);
  for (const origin of paired) {
    const normal = normalOrigin(origin);
    if (normal) out.add(normal);
  }
  return out;
}

/** True when `value` has the share address shape, on any host. */
export function hasShareShape(value: string): boolean {
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/r\/[A-Za-z0-9_-]{1,128}$/.test(value);
}

/**
 * True when `value` is a Spacedock Review share link: the share address shape, on review.spacedock.md or
 * on an origin in `paired` (the origins rr on this computer is paired with).
 */
export function isShareUrl(value: string, paired: readonly string[]): boolean {
  if (!hasShareShape(value)) return false;
  // The shape admits some addresses URL refuses (a port above 65535); those are not links.
  const origin = normalOrigin(value);
  return origin !== null && allowedOrigins(paired).has(origin);
}

/** The share links in `text`, in order and without repeats; links on other origins are left out. */
export function findShareUrls(text: string, paired: readonly string[]): string[] {
  const allowed = allowedOrigins(paired);
  return [...new Set(text.match(SHARE_URL_PATTERN) ?? [])].filter((url) => {
    const origin = normalOrigin(url);
    return origin !== null && allowed.has(origin);
  });
}

/** What the plugin says about a link of the share shape on an origin that does not count. */
export function notReviewOriginMessage(url: string): string {
  let host = url;
  try {
    if (hasShareShape(url)) host = new URL(url).host;
  } catch {
    // Not a valid address after all; name it as given.
  }
  return (
    `${host} is not a Spacedock Review service this computer knows. ` +
    "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo."
  );
}

/** What Review Web shows when the Review service refuses a link, keyed by the service's wording. */
export interface LinkRefusal {
  label: string;
  text: string;
  /** True when trying again cannot help. */
  stop: boolean;
}

const EXPIRED: LinkRefusal = {
  label: "Link expired",
  text: "This link has expired. Ask the person who sent it for a new one.",
  stop: true,
};
const NOT_FOUND: LinkRefusal = {
  label: "Link not found",
  text: "This link doesn't lead to a review. Check that you copied all of it, or ask the person who sent it.",
  stop: true,
};
const LINK_REFUSALS: Array<[string, LinkRefusal]> = [
  ["briefing has expired", EXPIRED],
  [
    "briefing is revoked",
    { label: "Link withdrawn", text: "The sender has withdrawn this link. Ask them if you still need it.", stop: true },
  ],
  [
    "room is disabled",
    { label: "Reviews closed", text: "Reviews on this link have been closed. Ask the person who sent it.", stop: true },
  ],
  [
    "hourly Room entry limit for this network reached",
    {
      label: "Too many visitors",
      text: "Too many people have opened review links from your network in the last hour. Try again later in the hour.",
      stop: false,
    },
  ],
  ["room not found", NOT_FOUND],
  ["briefing not found", NOT_FOUND],
];

/**
 * The refusal a failed answer names, or null. As Review Web does, a 5xx is never a refusal, and only
 * the JSON body's `error` field is read, and it must be the whole wording; anything else stays a generic error
 * that may be retried.
 */
export function linkRefusalIn(status: number, body: string): LinkRefusal | null {
  if (status >= 500) return null;
  let fields: { error?: unknown; code?: unknown } | null;
  try {
    fields = JSON.parse(body) as { error?: unknown; code?: unknown } | null;
  } catch {
    return null;
  }
  // The service's documented code names an expired link, whatever its wording.
  if (fields?.code === "ROOM_EXPIRED") return EXPIRED;
  const error = fields?.error;
  if (typeof error !== "string") return null;
  return LINK_REFUSALS.find(([wording]) => wording === error)?.[1] ?? null;
}

/** An error message for a refusal: "<label>. <text>", read back by refusalOfMessage. */
export function refusalMessage(refusal: LinkRefusal): string {
  return `${refusal.label}. ${refusal.text}`;
}

/** The refusal an error message carries, when it came from refusalMessage. */
export function refusalOfMessage(message: string): LinkRefusal | null {
  return LINK_REFUSALS.map(([, refusal]) => refusal).find((refusal) => message === refusalMessage(refusal)) ?? null;
}

const comment = z.object({
  id: z.string().nullable(),
  author: z.string(),
  authorKind: z.enum(["person", "agent", "owner", "unknown"]),
  body: z.string(),
  quote: z.string().nullable(),
  receivedAt: z.string().nullable(),
  earlierVersion: z.boolean(),
  mine: z.boolean(),
});
export type ReviewComment = z.output<typeof comment>;

const decision = z.object({
  decision: z.string(),
  reason: z.string().nullable(),
  by: z.string().nullable(),
  at: z.string().nullable(),
});

/** The most images one review carries, as the Review service limits them. */
export const MAX_REVIEW_IMAGES = 8;

/** A PNG, JPEG or GIF uploaded with the review; `uri` is the path the document writes it at. */
const reviewImage = z.object({
  uri: z.string(),
  mediaType: z.enum(["image/png", "image/jpeg", "image/gif"]),
  /** Stored size in pixels. */
  width: z.number(),
  height: z.number(),
  /** The file, base64. */
  bytes: z.string(),
});
export type ReviewImage = z.output<typeof reviewImage>;

export const reviewSnapshot = z.object({
  shareUrl: z.string(),
  briefingId: z.string(),
  version: z.number(),
  question: z.string().nullable(),
  publishedAt: z.string().nullable(),
  /** SHA-256 of the document, hex; Review Web shows its first 7 characters as "Rev". */
  artifactSha256: z.string().nullable(),
  documentName: z.string(),
  mediaType: z.string(),
  document: z.string(),
  /** The images uploaded with the document, at most MAX_REVIEW_IMAGES. Absent means none. */
  images: z.array(reviewImage).max(MAX_REVIEW_IMAGES).optional(),
  reviewerName: z.string(),
  /** True when this daemon's paired device published the Briefing and can list every comment. */
  publisherAccess: z.boolean(),
  /** Where the comment list came from. */
  commentSource: z.enum(["publisher", "session"]),
  /**
   * Set when reading every comment with this computer's rr device stopped at an HTTP redirect, which the
   * plugin refuses: the plain refusal text. Null otherwise, including after any other failed read.
   */
  publisherReadError: z.string().nullable(),
  /**
   * True when the publisher listed responses and some could not be read (an error status or a body of
   * another shape), so its comments and decision may be missing a part. Absent or false otherwise.
   */
  publisherIncomplete: z.boolean().optional(),
  /**
   * The owner's decision link, `<shareUrl>#decide`, which opens Review Web's Finish step. Set only when this
   * computer's rr device published the review and the share link's origin is the session's origin; null for a
   * reader. The plugin never decides: the owner does, signed in, on that page.
   */
  decideUrl: z.string().nullable(),
  comments: z.array(comment),
  decision: decision.nullable(),
  fetchedAt: z.string(),
});
export type ReviewSnapshot = z.output<typeof reviewSnapshot>;

export const openReviewRpc = defineRpc({
  name: "review.open",
  input: z.object({ shareUrl: z.string() }),
  output: reviewSnapshot,
});

/**
 * What is kept on this computer for a link: the document and its images, and nothing that depends on who
 * reads it (no comments, decision, reviewer, publisher data or decide link).
 */
export const storedDocument = reviewSnapshot.pick({
  shareUrl: true,
  briefingId: true,
  version: true,
  question: true,
  publishedAt: true,
  artifactSha256: true,
  documentName: true,
  mediaType: true,
  document: true,
  images: true,
  fetchedAt: true,
});
export type StoredDocument = z.output<typeof storedDocument>;

/**
 * The stored document for a link, read from this computer's own store with no request to Review; null when
 * nothing is stored (never opened, refused, corrupt). `cached` is true exactly when `document` is the stored copy. `identity` is an opaque digest of who reads the review
 * now (null with no session); the panel keys its fresh read by it.
 */
export const cachedReviewRpc = defineRpc({
  name: "review.cached",
  input: z.object({ shareUrl: z.string() }),
  output: z.object({ cached: z.boolean(), document: storedDocument.nullable(), identity: z.string().nullable() }),
});

/** A link Review refused for good (expired, withdrawn, closed, not found), sent to every open panel at once. */
export const refusalSubscription = defineSubscription({
  name: "review.refused.watch",
  input: z.object({}),
  event: z.object({ link: z.string(), message: z.string() }),
});

/** The longest quote Review takes, in UTF-16 units as Review counts them. */
export const MAX_QUOTE_LENGTH = 4000;
/**
 * A quote with nothing to find: only spaces, tabs and line breaks, the whitespace Review Web's matcher
 * treats as equal. Any other character, a no-break space included, is text Web can find.
 */
export const isBlankQuote = (quote: string) => !/[^ \t\n]/.test(quote);
export const QUOTE_TOO_LONG = `This quote is longer than ${MAX_QUOTE_LENGTH} characters, which Review does not take. Trim it to the part you mean.`;

export const commentRpc = defineRpc({
  name: "review.comment",
  input: z.object({
    shareUrl: z.string(),
    briefingId: z.string(),
    quote: z.string(),
    body: z.string(),
    /** Self-declared reviewer name. Empty keeps the Room's anonymous label. */
    name: z.string(),
  }),
  output: z.object({ resultId: z.string(), as: z.string() }),
});

export const publishRpc = defineRpc({
  name: "review.publish",
  input: z.object({ path: z.string(), question: z.string().optional() }),
  output: z.object({ shareUrl: z.string(), briefingId: z.string().nullable() }),
});

/** Timeline row kind of the card the `spacedock_review_show` agent tool appends. */
export const REVIEW_CARD_KIND = "spacedock-review-card";

export const reviewCardSchema = z.object({
  shareUrl: z.string(),
  title: z.string().nullable(),
  question: z.string().nullable(),
  documentName: z.string().nullable(),
  version: z.number().nullable(),
  commentCount: z.number().nullable(),
  decision: z.string().nullable(),
  /** The timeline row's own id, unique per card; absent on cards shown before it was added. */
  rowId: z.string().optional(),
});
export type ReviewCardData = z.output<typeof reviewCardSchema>;

const homeRow = z.object({
  shareUrl: z.string(),
  /** The Briefing's question, as Review Web's Home shows it; null when nothing on this computer knows it. */
  title: z.string().nullable(),
  documentName: z.string().nullable(),
  /** The local file it was published from, when rr on this computer published it. */
  localPath: z.string().nullable(),
  /** "published": this computer's rr device published it. "opened": opened here, published elsewhere. */
  source: z.enum(["published", "opened"]),
  createdAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  openedAt: z.string().nullable(),
  state: z.enum(["active", "expired", "revoked"]),
});
export type HomeRow = z.output<typeof homeRow>;

const homeList = z.object({
  rows: z.array(homeRow),
  /** Review origins this computer's device credential is bound to an account at. Empty means not paired. */
  paired: z.array(z.string()),
  /** Set when the device listing failed; rows then hold only what this computer knows. */
  listError: z.string().nullable(),
  fetchedAt: z.string(),
});
export type HomeList = z.output<typeof homeList>;

export const homeRpc = defineRpc({ name: "review.home", input: z.object({}), output: homeList });

const originsEvent = z.object({
  /** Review origins this computer holds a device credential for, besides review.spacedock.md. */
  paired: z.array(z.string()),
});

/** The origins with a device credential now, read from the credential folder (shared with rr) on the daemon host. */
export const originsRpc = defineRpc({ name: "review.origins", input: z.object({}), output: originsEvent });

/**
 * The paired origins, sent once on subscribe and again whenever they change. The daemon looks again
 * every ORIGINS_REFRESH_MS, so a pairing made while Paseo runs counts within that time.
 */
export const originsSubscription = defineSubscription({
  name: "review.origins.watch",
  input: z.object({}),
  event: originsEvent,
});
export const ORIGINS_REFRESH_MS = 10_000;
