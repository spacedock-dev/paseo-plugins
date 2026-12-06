import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** A share address on a Spacedock Review deployment: `https://<host>/r/<shareId>`. */
export const SHARE_URL_PATTERN = /https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/r\/[A-Za-z0-9_-]{1,128}/g;

export function findShareUrls(text: string): string[] {
  return [...new Set(text.match(SHARE_URL_PATTERN) ?? [])];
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
 * the JSON body's `error` field is read; anything else stays a generic error that may be retried.
 */
export function linkRefusalIn(status: number, body: string): LinkRefusal | null {
  if (status >= 500) return null;
  let error: unknown;
  try {
    error = (JSON.parse(body) as { error?: unknown } | null)?.error;
  } catch {
    return null;
  }
  if (typeof error !== "string") return null;
  const lower = error.toLowerCase();
  return LINK_REFUSALS.find(([wording]) => lower.includes(wording.toLowerCase()))?.[1] ?? null;
}

/** An error message for a refusal: "<label>. <text>", read back by refusalOfMessage. */
export function refusalMessage(refusal: LinkRefusal): string {
  return `${refusal.label}. ${refusal.text}`;
}

/** The refusal an error message carries, when it came from refusalMessage. */
export function refusalOfMessage(message: string): LinkRefusal | null {
  return LINK_REFUSALS.map(([, refusal]) => refusal).find((refusal) => message === refusalMessage(refusal)) ?? null;
}

export function isShareUrl(value: string): boolean {
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/r\/[A-Za-z0-9_-]{1,128}$/.test(value);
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
  reviewerName: z.string(),
  /** True when this daemon's paired device published the Briefing and can list every comment. */
  publisherAccess: z.boolean(),
  /** Where the comment list came from. */
  commentSource: z.enum(["publisher", "session"]),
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
  /** Review origins this computer's rr is paired with. Empty means not paired. */
  paired: z.array(z.string()),
  /** Set when the device listing failed; rows then hold only what this computer knows. */
  listError: z.string().nullable(),
  fetchedAt: z.string(),
});
export type HomeList = z.output<typeof homeList>;

export const homeRpc = defineRpc({ name: "review.home", input: z.object({}), output: homeList });
