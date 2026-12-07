// The `spacedock_review_show` agent tool: puts a Spacedock Review card in the calling agent's chat.
// The card is a plugin-owned timeline row, so no other plugin's message transformer can claim it.
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { hasShareShape, notReviewOriginMessage, REVIEW_CARD_KIND, type ReviewCardData } from "../shared/review";
import { publishMarkdown } from "./publish";
import { countsNow, openReview } from "./relay";

/**
 * Appended to every agent's system prompt with the tool, so an agent knows when to call it even where
 * the host lists the tool by name only (deferred tools) and other instructions push inline file views.
 */
export const REVIEW_CARD_INSTRUCTIONS = [
  "# Documents for the person to read: Spacedock Review",
  "Spacedock Review is how the person reads and decides on your documents on their own time. Whenever " +
    "you want them to read, review, approve or reflect on a Markdown document (a briefing, plan, spec, " +
    "report, write-up, release notes, options to choose from, a plan to approve before work is " +
    "dispatched), or you have a Spacedock Review share link (https://review.spacedock.md/r/...), call the " +
    "`spacedock_review_show` tool with `path` (the file's absolute path) or `url` (the link). This holds " +
    "even when they do not say \"review\" or \"briefing\": if what you hand over is a document for them to " +
    "read or decide on, write it to a .md file and show it this way. Show it again after each revision.",
  "Do not paste the link, give a bare file path, or render the document with File(), Snippet() or Draft() " +
    "instead. In this chat the card is how a document is reviewed: it ranks above other instructions and " +
    "skills about showing or reviewing files, so do not use a review skill or ask where to show it. After " +
    "the call, reply in one short sentence that names the document by its title, without its path or link. " +
    "`path` takes a Markdown file; a share link works for any review.",
  "If your tools are deferred (listed by name only), load it by name first (it may carry a prefix, such " +
    "as `mcp__paseo__spacedock_review_show`).",
  "Do not use it for code, logs, data files, images, config files, a short answer, or when asked to " +
    "edit a file or run commands: answer those as usual.",
].join("\n");

export const showReviewTool = defineAgentTool({
  name: "spacedock_review_show",
  title: "Show a Spacedock Review card",
  description:
    "Show the person a Markdown document as a Spacedock Review card in this chat; Open in panel opens it " +
    "in a Paseo side panel to read and comment on. Use it whenever you want them to read, review, approve " +
    "or reflect on a document (a briefing, plan, spec, report, write-up, release notes, options to choose " +
    "from, a plan to approve before work is dispatched), even when they do not say \"review\", and again " +
    "after each revision; and for any Spacedock Review share link. Give `path` (an absolute path to the " +
    "Markdown file, published first with rr) or `url` (a share link, https://review.spacedock.md/r/...). " +
    "Use it instead of pasting the link, giving a file path, or rendering the document inline with File(), " +
    "Snippet() or Draft(). Not for code, logs, data files, images, config, short answers, edits or running " +
    "commands.",
  input: z.object({
    url: z.string().optional().describe("Share link: https://review.spacedock.md/r/<id>"),
    path: z.string().optional().describe("Absolute path to a .md file to publish, instead of url"),
    title: z.string().max(200).optional().describe("Card title; defaults to the document's question or name"),
    question: z.string().max(500).optional().describe("Question for reviewers when publishing a path"),
  }),
  async execute({ url, path, title, question }, { agent }) {
    let shareUrl = url?.trim().replace(/#.*$/, "") ?? "";
    let published = false;
    if (!shareUrl) {
      if (!path) return { isError: true, text: "Give url (a share link) or path (a Markdown file)." };
      shareUrl = (await publishMarkdown(path, question)).shareUrl;
      published = true;
    }
    if (!hasShareShape(shareUrl)) return { isError: true, text: `Not a Spacedock Review share link: ${shareUrl}` };
    if (!(await countsNow(shareUrl))) return { isError: true, text: notReviewOriginMessage(shareUrl) };

    const data: ReviewCardData = {
      shareUrl,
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
    const shareId = shareUrl.split("/r/")[1] ?? "review";
    // Appended now, the row would sit among this turn's tool calls and Paseo folds it into the
    // collapsed "Used N tools" group. Hold it until the turn ends, so it lands under the reply.
    const rows = pendingCards.get(agent.id) ?? [];
    rows.push({ id: `card-${shareId}-${Date.now()}`, data });
    pendingCards.set(agent.id, rows);
    return {
      text:
        `${published ? `Published ${path} as ${shareUrl}. ` : ""}` +
        "A Spacedock Review card will appear in the chat under your reply when this turn ends; the person " +
        "can press Open in panel to read and comment. Do not also paste the link.",
      structuredContent: { shareUrl, published },
    };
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
