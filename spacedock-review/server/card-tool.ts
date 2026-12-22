// The `spacedock_review_show` agent tool: puts a Spacedock Review card in the calling agent's chat.
// The card is a plugin-owned timeline row, so no other plugin's message transformer can claim it.
import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  hasShareShape,
  notReviewOriginMessage,
  REVIEW_CARD_KIND,
  type ReviewCardData,
  type ReviewSnapshot,
} from "../shared/review";
import { SHARE_PREFIX } from "../shared/review-paths";
import { RESPONDED_PREFIX } from "../shared/responded";
import { createMarkdown, publishMarkdown } from "./publish";
import { countsNow, FAILURE_REASONS, failureKind, type FailureKind, openReview } from "./relay";

const REVISION_GUIDANCE =
  "For updates, find the original link in this conversation first. Use the original `path` and full `expectedUrl`. " +
  "If missing or mismatched, stop and ask for the original. Never turn an update into a new review. " +
  "Use `path` with `create: true` only for a first upload or a requested separate review on a fresh path. " +
  "Path alone stops. Without this call's structured receipt (published=true), claim no success or version. " +
  "Use its version only. An update needs revised=true and the original shareUrl. Ignore later reads for delivery.";

/**
 * Appended to every agent's system prompt with the tool, so an agent knows when to call it even where
 * the host lists the tool by name only (deferred tools) and other instructions push inline file views.
 */
export const REVIEW_CARD_INSTRUCTIONS = [
  "# Documents for the person to read: Spacedock Review",
  "Call `spacedock_review_show` with an absolute `path` for a finished Markdown document to read, review, " +
    "approve or reflect on (briefing, plan, spec, report, release notes, options, plan to approve before work is " +
    "dispatched), even without the word review. Open a share link with `url`. " +
    "For a document for them to read or approve (such as a plan " +
    "they will approve), write it to a .md file and show it with the card, not inline; show it again " +
    "after each revision. Do not ask where to show it. Checks or skills they asked for run first; this " +
    "covers only the handover.",
  "Creating or revising uploads the document to Spacedock Review, where anyone with the link can read it until " +
    "it expires. Before the first upload of a document, ask once, in one short line, whether to upload " +
    "it, and wait for the answer. Do not ask again for revisions of that document. Do not ask at all when " +
    "they asked for review: to review, approve (\"draft ... for me to approve\"), comment on, send or " +
    "share it; show the card at once. Nor for a share link (`url` uploads nothing).",
  REVISION_GUIDANCE,
  "Never paste the link or substitute a path, File(), Snippet() or Draft(). After a successful call, reply " +
    "briefly with the title, without its path or link. If the call fails, say what failed; you may then give the local path.",
  `When the person's message starts with "${RESPONDED_PREFIX}", they pressed I've responded on a card for ` +
    "the link in the message (not another review in this chat). Call `spacedock_review_read` with " +
    "that link first. If its version is newer than the one the message names, say a newer version is out " +
    "and do not act. Act only when binding is true; otherwise report the comments and " +
    "wait. With commentSource session or a readWarning, the comments may be partial; say so. If the read " +
    "fails or the link is revoked or expired, say so and do nothing else. Without that tool, report what " +
    "`subspace-relay-client feedback <link>` shows; it gives no version, so act on binding: yes only after " +
    "they confirm. Without either, say you cannot read it here and ask them to paste or summarize their " +
    "decision.",
  "Load deferred tools by name first (prefix may be `mcp__paseo__`).",
  "Do not use it for code, logs, data files, images, config files, a short answer, or when asked to " +
    "edit a file or run commands: answer those as usual.",
].join("\n");

export const showReviewTool = defineAgentTool({
  name: "spacedock_review_show",
  title: "Show a Spacedock Review card",
  description:
    "Show the person a Markdown document as a Spacedock Review card in this chat; Open in panel opens it " +
    "in a Paseo side panel to read and comment on. Use it when you hand over a finished document for them " +
    "to read, review, approve or reflect on (a briefing, plan, spec, report, write-up, release notes, " +
    "options to choose from, a plan to approve before work is dispatched), even when they do not say " +
    "\"review\", and again after each revision; and for any Spacedock Review share link. A document for " +
    "them to read or approve (such as a plan they will approve) goes to a .md file and this card, not " +
    "inline. Creating or revising from an absolute Markdown `path` uploads it to Spacedock Review (this computer must be paired; if it is not, the call says so), where " +
    "anyone with the link can read it until it expires: before a document's first upload, ask once in one " +
    "short line, unless they asked for review (to review, approve, e.g. \"draft ... for me to approve\", " +
    "comment on, send or share it), then show it at once; revisions need no new ask. " +
    REVISION_GUIDANCE + " `url` (a share " +
    "link, https://review.spacedock.md/r/...) uploads nothing. Use it instead of " + // check-api: not-a-route
    "pasting the link, giving a file path, or rendering the document inline with File(), Snippet() or " +
    "Draft(). If it fails, say so; you may give the local path. Not for code, logs, data files, images, " +
    "config, short answers, edits or running commands.",
  input: z.object({
    url: z.string().optional().describe("Share link: https://review.spacedock.md/r/<id>"), // check-api: not-a-route
    path: z.string().optional().describe("Absolute Markdown path. Requires expectedUrl or create: true to upload"),
    expectedUrl: z.string().optional().describe("With path, revise this exact original share link or stop"),
    create: z.literal(true).optional().describe("First upload of a fresh path only. Never use for an update"),
    title: z.string().max(200).optional().describe("Card title; defaults to the document's question or name"),
    question: z.string().max(500).optional().describe("Question for reviewers when publishing a path"),
  }),
  async execute({ url, path, expectedUrl, create, title, question }, { agent }) {
    if (create !== undefined && (create !== true || url !== undefined || expectedUrl !== undefined || !path)) {
      return { isError: true, text: "create: true requires path and excludes url and expectedUrl. Nothing was sent." };
    }
    if (expectedUrl !== undefined && (typeof expectedUrl !== "string" || url !== undefined || !path)) {
      return { isError: true, text: "expectedUrl requires path and cannot be combined with url. Nothing was sent." };
    }
    let shareUrl = url?.trim().replace(/#.*$/, "") ?? "";
    let published: Awaited<ReturnType<typeof publishMarkdown>> | null = null;
    if (!shareUrl) {
      if (!path || (expectedUrl === undefined && create !== true)) {
        return {
          isError: true,
          text: "Nothing was sent. Local file kept. For an update, find the original link in this conversation and give " +
            "the original path and expectedUrl. If missing, ask for it. Never switch an update to create. " +
            "Only for an authorized first upload, use path with create: true. To open a link, give url.",
        };
      }
      try {
        published = create === true
          ? await createMarkdown(path, question)
          : await publishMarkdown(path, question, undefined, expectedUrl);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Publishing failed.";
        const stopped = create === true
          ? " Local file kept. No confirmed receipt for this call. Do not resend an uncertain upload on another path."
          : " Local file kept. No new link was created. Updates always require expectedUrl.";
        return { isError: true, text: reason + stopped };
      }
      shareUrl = published.shareUrl;
    }
    if (!hasShareShape(shareUrl)) return { isError: true, text: `Not a Spacedock Review share link: ${shareUrl}` };
    if (!published && !(await countsNow(shareUrl))) return { isError: true, text: notReviewOriginMessage(shareUrl) };

    const data: ReviewCardData = {
      shareUrl,
      ...(published ? { receipt: { revised: published.revised, version: published.version } } : {}),
      title: title ?? null,
      question: question ?? null,
      documentName: null,
      version: null,
      commentCount: null,
      decision: null,
    };
    try {
      const snapshot = await openReview(shareUrl);
      data.question = snapshot.question ?? data.question;
      data.documentName = snapshot.documentName;
      data.version = snapshot.version;
      data.commentCount = snapshot.comments.length;
      data.decision = snapshot.decision?.decision ?? null;
    } catch {
      // The card still opens the review; the details are a nicety.
    }
    const shareId = shareUrl.split(SHARE_PREFIX)[1] ?? "review";
    // Appended now, the row would sit among this turn's tool calls and Paseo folds it into the
    // collapsed "Used N tools" group. Hold it until the turn ends, so it lands under the reply.
    // The renderer is not given the row's id, so the card carries it: I've responded keys its send by it.
    const rowId = `card-${shareId}-${randomUUID()}`;
    data.rowId = rowId;
    const rows = pendingCards.get(agent.id) ?? [];
    rows.push({ id: rowId, data });
    pendingCards.set(agent.id, rows);
    return {
      text:
        `${
          published
            ? published.revised
              ? `Sent ${path} as version ${published.version} on the original link ${shareUrl}. `
              : `Published ${path} as version ${published.version} of a new review ${shareUrl}. `
            : "Opened the link only. Nothing was published or updated. "
        }` +
        "A Spacedock Review card will appear in the chat under your reply when this turn ends; the person " +
        "can press Open in panel to read and comment. Do not also paste the link.",
      structuredContent: {
        shareUrl,
        published: published !== null,
        version: published?.version ?? null,
        ...(published ? { revised: published.revised } : {}),
      },
    };
  },
});


/**
 * What `spacedock_review_read` returns: the review's current version, the owner's decision and the comments
 * the plugin's own read path (openReview) could see. Built from the snapshot alone, so it carries no session
 * cookie, CSRF token or device secret: the snapshot holds none.
 */
export interface ReviewRead {
  shareUrl: string;
  /** The version the link serves now. Review's Room read gives no list of earlier versions. */
  version: number;
  documentName: string;
  question: string | null;
  publishedAt: string | null;
  /** The owner's decision, as the panel shows it under Decided; null while the review is open. */
  decision: { value: string; reason: string | null; by: string | null; at: string | null } | null;
  /** True only for the owner's decision. openReview never returns anyone else's as the decision. */
  binding: boolean;
  /**
   * "publisher": every comment, read with this computer's paired device, which published the review.
   * "session": only this session's own comments and any the review shares with readers.
   */
  commentSource: ReviewSnapshot["commentSource"];
  comments: Array<{
    authorKind: ReviewSnapshot["comments"][number]["authorKind"];
    author: string;
    quote: string | null;
    body: string;
    /**
     * True for a comment marked as written on an earlier version. The publisher listing has no marker
     * available, so false there does not mean the comment is on the current version.
     */
    earlierVersion: boolean;
  }>;
  /**
   * A fixed text when the read may be partial: the publisher read stopped (a refused redirect), so the
   * comments came from the session; or some listed responses could not be read, so comments or the decision
   * may be missing. Null for a complete read.
   */
  readWarning: string | null;
}

/** The read tool's warning when the publisher listed responses it could not all return. */
export const PUBLISHER_INCOMPLETE =
  "Some responses could not be read, so comments or the decision may be missing. Report these results as partial.";

export function reviewRead(snapshot: ReviewSnapshot): ReviewRead {
  const decision = snapshot.decision;
  return {
    shareUrl: snapshot.shareUrl,
    version: snapshot.version,
    documentName: snapshot.documentName,
    question: snapshot.question,
    publishedAt: snapshot.publishedAt,
    decision: decision ? { value: decision.decision, reason: decision.reason, by: decision.by, at: decision.at } : null,
    binding: decision !== null,
    commentSource: snapshot.commentSource,
    comments: snapshot.comments.map((c) => ({
      authorKind: c.authorKind,
      author: c.author,
      quote: c.quote,
      body: c.body,
      earlierVersion: c.earlierVersion,
    })),
    readWarning: snapshot.publisherReadError ?? (snapshot.publisherIncomplete ? PUBLISHER_INCOMPLETE : null),
  };
}

/** How a failed read begins, in the read tool and in the panel. */
export const READ_LEAD = "Could not read the review";

/**
 * The fixed text a failed read returns for each kind of failure. Nothing a server answered (a body, a status
 * text, a header such as Retry-After) and no error message reaches the agent: those can carry the session cookie.
 */
export const READ_FAILURES = Object.fromEntries(
  Object.entries(FAILURE_REASONS).map(([kind, reason]) => [kind, `${READ_LEAD}: ${reason}`]),
) as Record<FailureKind, string>;

/** The message a failed read returns: the fixed text for its kind, and nothing else. */
export function readFailure(error: unknown): string {
  return READ_FAILURES[failureKind(error)];
}

export const readReviewTool = defineAgentTool({
  name: "spacedock_review_read",
  title: "Read a Spacedock Review response",
  description:
    "Read a Spacedock Review share link (https://review.spacedock.md/r/...) and return JSON: `version`, " + // check-api: not-a-route
    "the version the link serves now; `decision` and `binding` (true only for the owner's decision; act " +
    "only on that); `commentSource` (\"publisher\": every comment, read with this computer's paired device; " +
    "\"session\": only this session's own comments and any the review shares with readers); `comments` " +
    "(authorKind, author, quote, body, earlierVersion: true marks one written on an earlier version; the " +
    "publisher listing has no marker available, so false there does not mean current); and `readWarning`, " +
    "set when comments or the decision may be missing: then report the results as partial. It gives no " +
    "list of earlier versions. Use it when " +
    "the person says they responded on a review. It uploads and changes nothing. A bad, revoked or expired " +
    "link, or no connection, comes back as an error message.",
  input: z.object({
    url: z.string().describe("Share link: https://review.spacedock.md/r/<id>"), // check-api: not-a-route
  }),
  async execute({ url }) {
    try {
      const read = reviewRead(await openReview(url));
      return { text: JSON.stringify(read, null, 2), structuredContent: { ...read } };
    } catch (error) {
      return { isError: true, text: readFailure(error) };
    }
  },
});

const pendingCards = new Map<string, Array<{ id: string; data: ReviewCardData }>>();

/** Appends the cards an agent asked for during the turn that just ended. */
export async function flushCards(
  agentId: string,
  append: (row: { type: "plugin"; id: string; kind: string; version: number; data: ReviewCardData }) => Promise<unknown>,
): Promise<void> {
  const rows = pendingCards.get(agentId);
  if (!rows) return;
  pendingCards.delete(agentId);
  for (const row of rows) {
    await append({ type: "plugin", id: row.id, kind: REVIEW_CARD_KIND, version: 1, data: row.data });
  }
}
