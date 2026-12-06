import type { PluginClientContext } from "@getpaseo/plugin/client";
import { REVIEW_PANEL_ID, ReviewMessage, reviewMessageSchema } from "./client/review-card";
import { requestReview } from "./client/pending";
import { ReviewTabIcon } from "./client/tab-icon";
import { ReviewPanel } from "./client/review-panel";
import { ReviewCard } from "./client/show-card";
import { findShareUrls, isShareUrl, publishRpc, REVIEW_CARD_KIND, reviewCardSchema } from "./shared/review";

// Another plugin (genui) draws ```ui and ```app blocks by taking over the message row; leave those
// messages to it rather than show its blocks as code.
const OTHER_PLUGIN_FENCE = /^\s*(```|~~~)\s*(ui|app)\s*$/m;

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: REVIEW_PANEL_ID,
    title: "Review",
    icon: ReviewTabIcon,
    locations: ["workspace", "explorer"],
    Component: ReviewPanel,
  });

  // Best effort: a message that carries a share link is drawn by this plugin: pressing the link in its text, or
  // the "Open review" card under it, opens the Review tab instead of the browser. Paseo has no hook
  // on link presses inside its own Markdown, so this replaces the message row.
  client.addTimelineTransformer({
    id: "review-links",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      if (phase !== "complete") return undefined;
      const shareUrls = findShareUrls(item.text);
      if (shareUrls.length === 0 || OTHER_PLUGIN_FENCE.test(item.text)) return undefined;
      return {
        items: [
          { type: "plugin", kind: "review-message", version: 1, data: { text: item.text, shareUrls, role: "assistant" } },
        ],
      };
    },
  });
  client.addTimelineTransformer({
    id: "review-links-user",
    query: { itemType: "user_message" },
    transform({ item }) {
      const shareUrls = findShareUrls(item.text);
      if (shareUrls.length === 0 || (item.images?.length ?? 0) > 0 || OTHER_PLUGIN_FENCE.test(item.text)) {
        return undefined;
      }
      return {
        items: [
          { type: "plugin", kind: "review-message", version: 1, data: { text: item.text, shareUrls, role: "user" } },
        ],
      };
    },
  });
  client.addTimelineRenderer({
    kind: "review-message",
    version: 1,
    schema: reviewMessageSchema,
    Component: ReviewMessage,
  });

  // The card the spacedock_review_show agent tool appends: a plugin-owned row, the main path.
  client.addTimelineRenderer({
    kind: REVIEW_CARD_KIND,
    version: 1,
    schema: reviewCardSchema,
    Component: ReviewCard,
  });

  client.addSlashCommand({
    name: "review",
    description: "Open a Spacedock Review in a side panel: a share link, or a Markdown file to publish",
    argumentHint: "<share-url | file.md> [question]",
    context: "workspace",
    async onSubmit({ args, rpc, workspace, workspaceLayout }) {
      const [target = "", ...rest] = args.split(/\s+/);
      let shareUrl = target.replace(/#.*$/, "");
      if (!isShareUrl(shareUrl)) {
        if (!target) throw new Error("Give a share link or a Markdown file path.");
        const path = target.startsWith("/") ? target : `${workspace.directory.replace(/\/$/, "")}/${target}`;
        const published = await rpc(publishRpc, { path, question: rest.join(" ") || undefined });
        shareUrl = published.shareUrl;
      }
      requestReview(workspace.id, shareUrl);
      workspaceLayout.open(
        { panelId: REVIEW_PANEL_ID },
        { placement: { type: "beside" } },
      );
    },
  });

  return () => {};
}
