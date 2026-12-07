// The `spacedock_review_show` agent tool: puts a Spacedock Review card in the calling agent's chat.
// The card is a plugin-owned timeline row, so no other plugin's message transformer can claim it.
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { hasShareShape, notReviewOriginMessage, REVIEW_CARD_KIND, type ReviewCardData } from "../shared/review";
import { publishMarkdown } from "./publish";
import { mayRequest, openReview } from "./relay";

export const showReviewTool = defineAgentTool({
  name: "spacedock_review_show",
  title: "Show a Spacedock Review card",
  description:
    "Show the person a Spacedock Review card in this chat, with an Open in panel button that opens the " +
    "document in a Paseo side panel to read and comment on it. Give `url` (a share link, " +
    "https://review.spacedock.md/r/...) or `path` (an absolute path to a Markdown file to publish first " +
    "with rr). Prefer this over pasting a share link: a pasted link opens the browser.",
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
    if (!(await mayRequest(shareUrl))) return { isError: true, text: notReviewOriginMessage(shareUrl) };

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
