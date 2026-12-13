// The `spacedock_review_show` agent tool: puts a Spacedock Review card in the calling agent's chat.
// The card is a plugin-owned timeline row, so no other plugin's message transformer can claim it.
import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  hasShareShape,
  isShareUrl,
  notReviewOriginMessage,
  REVIEW_CARD_KIND,
  type ReviewCardData,
  type ReviewSnapshot,
} from "../shared/review";
import { SHARE_PREFIX } from "../shared/review-paths";
import { RESPONDED_PREFIX } from "../shared/responded";
import { publishMarkdown } from "./publish";
import {
  countsNow,
  FAILURE_REASONS,
  failureKind,
  type FailureKind,
  openReview,
  pairedOrigins,
} from "./relay";

/**
 * Appended to every agent's system prompt with the tool, so an agent knows when to call it even where
 * the host lists the tool by name only (deferred tools) and other instructions push inline file views.
 */
export const REVIEW_CARD_INSTRUCTIONS = [
  "# Documents for the person to read: Spacedock Review",
  "Spacedock Review is how the person reads and decides on your documents on their own time. When you " +
    "hand over a finished Markdown document for them to read, review, approve or reflect on (a briefing, " +
    "plan, spec, report, write-up, release notes, options to choose from, a plan to approve before work is " +
    "dispatched), or you have a Spacedock Review share link (https://review.spacedock.md/r/...), call the " + // check-api: not-a-route
    "`spacedock_review_show` tool with `path` (an absolute path) or `url` (the link), even when they do not " +
    "say \"review\". When what you hand over is a document for them to read or approve (such as a plan " +
    "they will approve), write it to a .md file and show it with the card, not inline; show it again " +
    "after each revision. Do not ask where to show it. Checks or skills they asked for run first; this " +
    "covers only the handover.",
  "Showing a `path` uploads the document to Spacedock Review, where anyone with the link can read it until " +
    "it expires. Before the first upload of a document, ask once, in one short line, whether to upload " +
    "it, and wait for the answer. Do not ask again for revisions of that document. Do not ask at all when " +
    "they asked for review: to review, approve (\"draft ... for me to approve\"), comment on, send or " +
    "share it; show the card at once. Nor for a share link (`url` uploads nothing).",
  "Give any review.spacedock.md share link as a card: call `spacedock_review_show` with the link, and " +
    "never paste it. Do not give a bare file path, or render the document with File(), Snippet() or " +
    "Draft() instead. After a successful call, reply briefly, naming the document by its title, " +
    "without its path or link. If the call fails, say what failed; you may then give the local path. " +
    "`path` takes a Markdown file; a share link works for any review.",
  `When the person's message starts with "${RESPONDED_PREFIX}", they pressed I've responded on a card for ` +
    "the link in the message (not another review in this chat). Call `spacedock_review_read` with " +
    "that link first. If its version is newer than the one the message names, say a newer version is out " +
    "and do not act. Act only when binding is true; otherwise report the comments and " +
    "wait. With commentSource session or a readWarning, the comments may be partial; say so. If the read " +
    "fails or the link is revoked or expired, say so and do nothing else. Without that tool, report what " +
    "`subspace-relay-client feedback <link>` shows; it gives no version, so act on binding: yes only after " +
    "they confirm. Without either, say you cannot read it here and ask them to paste or summarize their " +
    "decision.",
  "If your tools are deferred (listed by name only), load a tool by name first (it may carry a prefix, " +
    "such as `mcp__paseo__spacedock_review_show`).",
  "Do not use it for code, logs, data files, images, config files, a short answer, or when asked to " +
    "edit a file or run commands: answer those as usual.",
].join("\n");

/** The card's data for a share link: the review's snapshot details when they can be read, else link-only. */
async function cardData(
  shareUrl: string,
  given: { title: string | null; question: string | null },
): Promise<ReviewCardData> {
  const data: ReviewCardData = {
    shareUrl,
    title: given.title,
    question: given.question,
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
  return data;
}

/** How long turn end waits for the details of the automatic cards, all fetched together. */
const DETAILS_WAIT_MS = 5000;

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
    "inline. `path` (an absolute path to a Markdown file) uploads it to Spacedock Review (this computer must be paired; if it is not, the call says so), where " +
    "anyone with the link can read it until it expires: before a document's first upload, ask once in one " +
    "short line, unless they asked for review (to review, approve, e.g. \"draft ... for me to approve\", " +
    "comment on, send or share it), then show it at once; revisions need no new ask, and showing the same path again sends it as the next version of the same link. `url` (a share " +
    "link, https://review.spacedock.md/r/...) uploads nothing. Use it instead of " + // check-api: not-a-route
    "pasting the link, giving a file path, or rendering the document inline with File(), Snippet() or " +
    "Draft(). If it fails, say so; you may give the local path. Not for code, logs, data files, images, " +
    "config, short answers, edits or running commands.",
  input: z.object({
    url: z.string().optional().describe("Share link: https://review.spacedock.md/r/<id>"), // check-api: not-a-route
    path: z.string().optional().describe("Absolute path to a .md file to publish, instead of url"),
    title: z.string().max(200).optional().describe("Card title; defaults to the document's question or name"),
    question: z.string().max(500).optional().describe("Question for reviewers when publishing a path"),
  }),
  async execute({ url, path, title, question }, { agent }) {
    let shareUrl = url?.trim().replace(/#.*$/, "") ?? "";
    let published: Awaited<ReturnType<typeof publishMarkdown>> | null = null;
    if (!shareUrl) {
      if (!path) return { isError: true, text: "Give url (a share link) or path (a Markdown file)." };
      try {
        published = await publishMarkdown(path, question);
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : "Publishing failed." };
      }
      shareUrl = published.shareUrl;
    }
    if (!hasShareShape(shareUrl)) return { isError: true, text: `Not a Spacedock Review share link: ${shareUrl}` };
    if (!(await countsNow(shareUrl))) return { isError: true, text: notReviewOriginMessage(shareUrl) };

    const data = await cardData(shareUrl, { title: title ?? null, question: question ?? null });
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
              ? `Sent ${path} as version ${published.version} of ${shareUrl}. `
              : `Published ${path} as ${shareUrl}. `
            : ""
        }` +
        "A Spacedock Review card will appear in the chat under your reply when this turn ends; the person " +
        "can press Open in panel to read and comment. Do not also paste the link.",
      structuredContent: { shareUrl, published: published !== null, version: published?.version ?? null },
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

/** Share links already carded in an agent's chat (by the tool or automatically), by canonical key. */
const shownLinks = new Map<string, Set<string>>();

/** Lower-case origin plus path: the same destination whatever its host case, default port or fragment. */
function linkKey(url: string): string {
  const parsed = new URL(url);
  return parsed.origin + parsed.pathname;
}

/** What opens a Markdown container line: quote marks and list markers before its content. */
const CONTAINER_PREFIX = /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)*[ \t]*/;

/**
 * Text with fenced and inline code replaced by blanks, so an example link there is left literal. Fences are
 * read inside quotes and list items too. Where a line may or may not be code, it is taken as code.
 */
function withoutCode(text: string): string {
  const kept: string[] = [];
  let fence: { char: string; size: number; quoted: boolean } | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    const body = line.slice(CONTAINER_PREFIX.exec(line)?.[0].length ?? 0);
    if (fence) {
      // A fence opened in a quote ends where the quote does.
      if (fence.quoted && !/^[ \t]*>/.test(line)) fence = null;
      else {
        const close = /^(`{3,}|~{3,})[ \t]*$/.exec(body);
        if (close && close[1][0] === fence.char && close[1].length >= fence.size) fence = null;
        kept.push("");
        continue;
      }
    }
    // A backtick fence's info string has no backtick: "```x```" is an inline span.
    const open = /^(`{3,})[^`]*$/.exec(body) ?? /^(~{3,})/.exec(body);
    if (open) {
      fence = { char: open[1][0], size: open[1].length, quoted: /^[ \t]*>/.test(line) };
      kept.push("");
      continue;
    }
    kept.push(line);
  }
  // An escaped backtick is a literal one. A code span runs between backtick runs of the same length and does
  // not cross a blank line.
  return kept
    .join("\n")
    .replace(/(?<!\\)((?:\\\\)*)\\`/g, "$1\uE000")
    .replace(/(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g, " ")
    .replace(/\uE000/g, " ");
}

/**
 * The share links an agent's reply names, in order of first mention, on review.spacedock.md or a paired origin.
 * A link ends at whitespace, a bracket or a quote; sentence punctuation after it is not part of it (a share
 * id's own `_` and `-` are); a fragment is dropped. A candidate with a query or more path is not a share link.
 */
export function replyShareLinks(text: string, paired: readonly string[]): string[] {
  const links: string[] = [];
  for (const match of withoutCode(text).matchAll(/https:\/\/[^\s<>()[\]{}"'`]+/gi)) {
    const candidate = match[0].replace(/#.*$/, "").replace(/[.,;:!?*]+$/, "");
    if (!hasShareShape(candidate) || !isShareUrl(candidate, paired)) continue;
    const url = new URL(candidate);
    links.push(url.origin + url.pathname);
  }
  return links;
}

type CardRow = { type: "plugin"; id: string; kind: string; version: number; data: ReviewCardData };
type QueuedCard = { id: string; data: ReviewCardData };

/**
 * Takes the cards the agent asked for so far out of the queue. A turn's hook takes them before it awaits
 * anything, so a newer turn's cards are never taken by an older turn's hook.
 */
export function takeCards(agentId: string): QueuedCard[] {
  const rows = pendingCards.get(agentId) ?? [];
  pendingCards.delete(agentId);
  return rows;
}

/**
 * Appends `queued` (the cards the agent asked for during the turn that just ended), then one card for each
 * share link its replies (`replies`, one string per assistant message) name that has no card yet in this
 * agent's chat. A link is held from the moment its details are asked for and counts as shown only once its
 * card was appended. `isCurrent` says whether no newer turn has started: automatic cards land under the
 * newest reply, so an older turn adds none and its links stay eligible.
 */
export async function flushCards(
  agentId: string,
  append: (row: CardRow) => Promise<unknown>,
  replies: readonly string[] = [],
  queued: readonly QueuedCard[] = takeCards(agentId),
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const shown = shownLinks.get(agentId) ?? new Set<string>();
  shownLinks.set(agentId, shown);
  let failure: unknown = null;
  const refused = new Set<string>();
  for (const row of queued) {
    try {
      await append({ type: "plugin", id: row.id, kind: REVIEW_CARD_KIND, version: 1, data: row.data });
      shown.add(linkKey(row.data.shareUrl));
    } catch (error) {
      failure ??= error;
      refused.add(linkKey(row.data.shareUrl));
    }
  }
  if (replies.length > 0 && isCurrent()) {
    const paired = await pairedOrigins().catch(() => []);
    const fresh: string[] = [];
    for (const reply of replies) {
      for (const shareUrl of replyShareLinks(reply, paired)) {
        const key = linkKey(shareUrl);
        if (shown.has(key) || refused.has(key)) continue;
        shown.add(key);
        fresh.push(shareUrl);
      }
    }
    try {
      // The same details the tool's cards carry, fetched together and for a bounded time.
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(resolve, DETAILS_WAIT_MS, null);
      });
      const details = await Promise.all(
        fresh.map((shareUrl) =>
          Promise.race([cardData(shareUrl, { title: null, question: null }), timeout]).then(
            (data) => data ?? cardData0(shareUrl),
          ),
        ),
      ).finally(() => clearTimeout(timer));
      for (const data of details) {
        const key = linkKey(data.shareUrl);
        if (!isCurrent()) {
          shown.delete(key);
          continue;
        }
        const shareId = data.shareUrl.split(SHARE_PREFIX)[1] ?? "review";
        const id = `card-${shareId}-auto-${randomUUID()}`;
        data.rowId = id;
        try {
          await append({ type: "plugin", id, kind: REVIEW_CARD_KIND, version: 1, data });
        } catch {
          // The host refused the row; the link stays unshown so a later reply may card it.
          shown.delete(key);
        }
      }
    } catch (error) {
      for (const url of fresh) shown.delete(linkKey(url));
      throw error;
    }
  }
  if (failure) throw failure;
}

/** A link-only card's data. */
function cardData0(shareUrl: string): ReviewCardData {
  return { shareUrl, title: null, question: null, documentName: null, version: null, commentCount: null, decision: null };
}
