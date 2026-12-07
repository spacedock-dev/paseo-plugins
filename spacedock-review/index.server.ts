import type { PluginServerContext } from "@getpaseo/plugin/server";
import { flushCards, showReviewTool } from "./server/card-tool";
import { listHome, recordOpened } from "./server/home";
import { publishMarkdown } from "./server/publish";
import { watchOrigins } from "./server/origins";
import { openReview, pairedOrigins, postComment } from "./server/relay";
import { commentRpc, homeRpc, openReviewRpc, originsRpc, originsSubscription, publishRpc } from "./shared/review";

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
  // Every agent gets spacedock_review_show, which puts a Review card in its chat.
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...request.tools, showReviewTool],
  }));
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    await flushCards(agent.id, (row) => paseo.agents.ref(agent.id).timeline.append(row));
  });
  return () => {};
}
