import type { PluginServerContext } from "@getpaseo/plugin/server";
import { flushCards, REVIEW_CARD_INSTRUCTIONS, showReviewTool } from "./server/card-tool";
import { listHome, recordOpened } from "./server/home";
import { PAIRING_AND_DECIDING } from "./shared/features";
import { pairSessions } from "./server/pair";
import { flushPairCards, pairTool } from "./server/pair-tool";
import { publishMarkdown } from "./server/publish";
import { watchOrigins } from "./server/origins";
import { openReview, pairedOrigins, postComment } from "./server/relay";
import {
  pairAgainRpc,
  pairCancelRpc,
  pairCheckRpc,
  pairOverviewSubscription,
  pairStartRpc,
  pairWatchSubscription,
} from "./shared/pair";
import { commentRpc, homeRpc, openReviewRpc, originsRpc, originsSubscription, publishRpc, REVIEW_ORIGIN } from "./shared/review";

export default function contribute(server: PluginServerContext) {
  server.handle(openReviewRpc, async ({ shareUrl }) => {
    const snapshot = await openReview(shareUrl);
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
  server.handle(commentRpc, (input) => postComment(input));
  server.handle(publishRpc, ({ path, question }) => publishMarkdown(path, question));

  // Pairing: the code and link go to the person's app over pair.watch only. With pairing off (0.1.0),
  // none of these is answered, so no client can start or follow an rr pair run.
  if (PAIRING_AND_DECIDING) {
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

  // Every agent gets spacedock_review_show, which puts a Review card in its chat, with a short
  // instruction saying when to call it; with pairing on, also spacedock_review_pair, which puts a
  // pairing card there.
  const extraTools = PAIRING_AND_DECIDING ? [showReviewTool, pairTool()] : [showReviewTool];
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    appendSystemPrompt: [...(request.appendSystemPrompt ?? []), REVIEW_CARD_INSTRUCTIONS],
    tools: [...request.tools, ...extraTools],
  }));
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    await flushCards(agent.id, (row) => paseo.agents.ref(agent.id).timeline.append(row));
    if (PAIRING_AND_DECIDING) {
      await flushPairCards(agent.id, (row) => paseo.agents.ref(agent.id).timeline.append(row));
    }
  });
  return () => pairSessions.dispose();
}
