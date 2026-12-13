import type { PluginServerContext } from "@getpaseo/plugin/server";
import { flushCards, READ_LEAD, readReviewTool, REVIEW_CARD_INSTRUCTIONS, showReviewTool, takeCards } from "./server/card-tool";
import { listHome, recordOpened } from "./server/home";
import { PAIRING } from "./shared/features";
import { pairSessions } from "./server/pair";
import { flushPairCards, pairTool } from "./server/pair-tool";
import { publishMarkdown } from "./server/publish";
import { watchOrigins } from "./server/origins";
import { COMMENT_LEAD, failureText, openReview, pairedOrigins, postComment } from "./server/relay";
import {
  pairAgainRpc,
  pairCancelRpc,
  pairCheckRpc,
  pairOverviewSubscription,
  pairStartRpc,
  pairWatchSubscription,
} from "./shared/pair";
import { commentRpc, homeRpc, openReviewRpc, originsRpc, originsSubscription, publishRpc, REVIEW_ORIGIN } from "./shared/review";

/**
 * `work`, or on failure an Error whose message is only failureText: the panel shows that message, so no
 * server text, header or error message reaches it.
 */
async function shown<T>(work: () => Promise<T>, lead: string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new Error(failureText(error, lead));
  }
}

export default function contribute(server: PluginServerContext) {
  server.handle(openReviewRpc, async ({ shareUrl }) => {
    // Opening fails with the same fixed texts spacedock_review_read gives.
    const snapshot = await shown(() => openReview(shareUrl), READ_LEAD);
    // Home lists reviews opened here; failing to remember one must not fail the open.
    await recordOpened(snapshot).catch(() => {});
    return snapshot;
  });
  server.handle(homeRpc, () => listHome());
  server.handle(originsRpc, async () => ({ paired: await pairedOrigins() }));
  // Returns at once: a settled promise would close the subscription.
  server.handle(originsSubscription, (_input, { push, signal }) => {
    void watchOrigins(push, signal).catch(() => {});
  });
  server.handle(commentRpc, (input) => shown(() => postComment(input), COMMENT_LEAD));
  server.handle(publishRpc, ({ path, question }) => publishMarkdown(path, question));

  // Pairing: the code and link go to the person's app over pair.watch only. With pairing off, none of
  // these is answered, so no client can start or follow a pairing.
  if (PAIRING) {
    server.handle(pairStartRpc, ({ origin }) => pairSessions.start(origin ?? REVIEW_ORIGIN));
    server.handle(pairWatchSubscription, ({ sessionId, origin }, { push, signal }) => {
      pairSessions.watch(sessionId, origin, (view) => void push(view).catch(() => {}), signal);
    });
    server.handle(pairOverviewSubscription, (_input, { push, signal }) => {
      pairSessions.watchOverview((overview) => void push(overview).catch(() => {}), signal);
    });
    server.handle(pairCancelRpc, ({ sessionId }) => pairSessions.cancel(sessionId));
    server.handle(pairCheckRpc, ({ sessionId }) => pairSessions.check(sessionId));
    server.handle(pairAgainRpc, ({ sessionId }) => pairSessions.again(sessionId));
  }

  // Every agent gets spacedock_review_show, which puts a Review card in its chat, and
  // spacedock_review_read, which reads a review's version, decision and comments, with a short
  // instruction saying when to call them; with pairing on, also spacedock_review_pair, which puts a
  // pairing card there.
  const extraTools = PAIRING ? [showReviewTool, readReviewTool, pairTool()] : [showReviewTool, readReviewTool];
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    appendSystemPrompt: [...(request.appendSystemPrompt ?? []), REVIEW_CARD_INSTRUCTIONS],
    tools: [...request.tools, ...extraTools],
  }));
  // The newest turn started for each agent: an older turn's hook adds no automatic card once a newer one began.
  const latestTurn = new Map<string, string | null>();
  server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    latestTurn.set(agent.id, turnId);
  });
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const handle = paseo.agents.ref(agent.id);
    // Taken before anything is awaited: a newer turn may queue its own card while the read is out.
    const queued = takeCards(agent.id);
    // The replies of this turn, for share links that no tool call carded. A failed or canceled turn, an
    // unknown turn, a newer turn or a failed read gives none; the tool's own cards are flushed regardless.
    let replies: string[] = [];
    if (turnId !== null && outcome.kind === "completed") {
      try {
        const page = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
        replies = page.entries.flatMap((entry) =>
          entry.turnId === turnId && entry.item.type === "assistant_message" ? [entry.item.text] : [],
        );
      } catch {
        replies = [];
      }
    }
    try {
      await flushCards(agent.id, (row) => handle.timeline.append(row), replies, queued, () => !latestTurn.has(agent.id) || latestTurn.get(agent.id) === turnId);
    } catch {
      // A refused row must not stop the pairing cards below.
    }
    if (PAIRING) {
      await flushPairCards(agent.id, (row) => handle.timeline.append(row));
    }
  });
  return () => pairSessions.dispose();
}
