import type { PluginServerContext } from "@getpaseo/plugin/server";
import { flushCards, READ_LEAD, readReviewTool, REVIEW_CARD_INSTRUCTIONS, showReviewTool } from "./server/card-tool";
import { listHome, recordOpened } from "./server/home";
import { PAIRING } from "./shared/features";
import { pairSessions } from "./server/pair";
import { flushPairCards, pairTool } from "./server/pair-tool";
import { publishMarkdown } from "./server/publish";
import { watchOrigins } from "./server/origins";
import { COMMENT_LEAD, countsNow, failureText, identityOf, openReview, pairedOrigins, postComment, ReviewError } from "./server/relay";
import { beginRead, clearSnapshot, readSnapshot, storeSnapshot, watchRefusals } from "./server/snapshot-cache";
import {
  pairAgainRpc,
  pairCancelRpc,
  pairCheckRpc,
  pairOverviewSubscription,
  pairStartRpc,
  pairWatchSubscription,
} from "./shared/pair";
import { cachedReviewRpc, commentRpc, homeRpc, openReviewRpc, originsRpc, originsSubscription, publishRpc, refusalMessage, refusalSubscription, REVIEW_ORIGIN } from "./shared/review";

/**
 * `work`, or on failure an Error whose message is only failureText: the panel shows that message, so no
 * server text, header or error message reaches it.
 */
async function shown<T>(work: () => Promise<T>, lead: string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // The panel shows this error, and a `cause` would carry the server text this function keeps from it.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(failureText(error, lead));
  }
}

export default function contribute(server: PluginServerContext) {
  server.handle(openReviewRpc, async ({ shareUrl }) => {
    // Opening fails with the same fixed texts spacedock_review_read gives.
    const began = beginRead();
    const snapshot = await shown(
      () =>
        openReview(shareUrl).catch(async (error: unknown) => {
          // A refusal that cannot pass (expired, withdrawn, closed, not found) ends the stored copy, and every open panel's.
          if (error instanceof ReviewError && error.refusal?.stop) {
            await clearSnapshot(shareUrl.trim().replace(/#.*$/, ""), refusalMessage(error.refusal));
          }
          throw error;
        }),
      READ_LEAD,
    );
    await storeSnapshot(snapshot, began).catch(() => {});
    // Home lists reviews opened here; failing to remember one must not fail the open.
    await recordOpened(snapshot).catch(() => {});
    return snapshot;
  });
  // The document the panel was last shown, with no request to Review. The read tool never goes through here:
  // it always reads fresh.
  server.handle(cachedReviewRpc, async ({ shareUrl }) => {
    const link = shareUrl.trim().replace(/#.*$/, "");
    if (!(await countsNow(link))) return { cached: false, document: null, identity: null };
    const document = await readSnapshot(link).catch(() => null);
    return { cached: document !== null, document, identity: await identityOf(link) };
  });
  // Returns at once: a settled promise would close the subscription.
  server.handle(refusalSubscription, (_input, { push, signal }) => {
    watchRefusals((event) => void push(event).catch(() => {}), signal);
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
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    await flushCards(agent.id, (row) => paseo.agents.ref(agent.id).timeline.append(row));
    if (PAIRING) {
      await flushPairCards(agent.id, (row) => paseo.agents.ref(agent.id).timeline.append(row));
    }
  });
  return () => pairSessions.dispose();
}
