// The `spacedock_review_pair` agent tool: puts a pairing card in the calling agent's chat. The agent
// gets a fixed sentence and the row gets `{ sessionId, origin }`: the pairing code and link reach only
// the card, over pair.watch, never the agent.
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { PAIR_CARD_KIND, type PairCardData } from "../shared/pair";
import { REVIEW_ORIGIN } from "../shared/review";
import { PairError, type PairSessions, pairSessions } from "./pair";

export const PAIR_TOOL_TEXT =
  "A pairing card will appear in the chat. The person pairs in their own browser. " +
  "Do not run rr pair yourself and do not ask for the code.";

const pendingPairCards = new Map<string, Array<{ id: string; data: PairCardData }>>();

export function pairTool(sessions: PairSessions = pairSessions) {
  return defineAgentTool({
    name: "spacedock_review_pair",
    title: "Pair this computer with Spacedock Review",
    description:
      "Show the person a card that pairs this computer with Spacedock Review, so this computer can " +
      "publish reviews to their account. The person finishes pairing in their own browser. In Paseo, use this instead of running " +
      "`rr pair`, and never repeat a pairing code or pairing link. `origin` defaults to " +
      `${REVIEW_ORIGIN}.`,
    input: z.object({
      origin: z.string().optional().describe(`The Spacedock Review address, https://<host>; default ${REVIEW_ORIGIN}`),
    }),
    async execute({ origin }, { agent }) {
      let started;
      try {
        started = await sessions.start(origin ?? REVIEW_ORIGIN);
      } catch (error) {
        return { isError: true, text: error instanceof PairError ? error.message : "Could not start pairing." };
      }
      // Held until the turn ends, like the Review card, so it lands under the reply.
      const rows = pendingPairCards.get(agent.id) ?? [];
      if (!rows.some((row) => row.data.sessionId === started.sessionId)) {
        rows.push({ id: `pair-${started.sessionId}`, data: { sessionId: started.sessionId, origin: started.origin } });
      }
      pendingPairCards.set(agent.id, rows);
      return { text: PAIR_TOOL_TEXT, structuredContent: { shown: true } };
    },
  });
}

/** Appends the pairing cards an agent asked for during the turn that just ended. */
export async function flushPairCards(
  agentId: string,
  append: (row: { type: "plugin"; id: string; kind: string; version: number; data: PairCardData }) => Promise<unknown>,
): Promise<void> {
  const rows = pendingPairCards.get(agentId);
  if (!rows) return;
  pendingPairCards.delete(agentId);
  for (const row of rows) {
    await append({ type: "plugin", id: row.id, kind: PAIR_CARD_KIND, version: 1, data: row.data });
  }
}
