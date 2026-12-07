// Which links in chat are review links. The client knows review.spacedock.md, and learns the origins rr
// on the daemon host is paired with from the daemon's watch: once when the plugin loads and again whenever
// the daemon sees them change (it looks every ORIGINS_REFRESH_MS). The watch is the only writer of this
// list. Links the person types (/review, Home's Open) are checked against a fresh answer of their own.
import type {
  PluginClientContext,
  PluginClientSlashCommandContribution,
  PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import {
  findShareUrls,
  hasShareShape,
  isShareUrl,
  notReviewOriginMessage,
  originsRpc,
  originsSubscription,
  publishRpc,
} from "../shared/review";
import { requestReview } from "./pending";

let paired: readonly string[] = [];

/** The paired origins this client last heard of. */
export function pairedOrigins(): readonly string[] {
  return paired;
}

/** Only the watch calls this, so an older answer fetched elsewhere can never overwrite a newer event. */
function setPairedOrigins(origins: readonly string[]): void {
  paired = [...origins];
}

/** True when `url` is a review link by what this client knows now. */
export function isReviewLink(url: string): boolean {
  return isShareUrl(url, paired);
}

/** Keeps the paired origins current while the plugin runs. Returns the cleanup. */
export function watchPairedOrigins(client: Pick<PluginClientContext, "subscribe">): () => void {
  const handle = client.subscribe(originsSubscription, {}, (event) => setPairedOrigins(event.paired));
  handle.ready.catch(() => {});
  return () => handle();
}

// Another plugin (genui) draws ```ui and ```app blocks by taking over the message row; leave those
// messages to it rather than show its blocks as code.
const OTHER_PLUGIN_FENCE = /^\s*(```|~~~)\s*(ui|app)\s*$/m;

/**
 * Best effort: a message that carries a review link is drawn by this plugin: pressing the link in its text,
 * or the "Open review" card under it, opens the Review tab instead of the browser. Paseo has no hook on
 * link presses inside its own Markdown, so this replaces the message row. Other `/r/` links stay as they are.
 */
export const reviewLinkTransformers: [
  PluginTimelineTransformerContribution<"assistant_message">,
  PluginTimelineTransformerContribution<"user_message">,
] = [
  {
    id: "review-links",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      if (phase !== "complete") return undefined;
      const shareUrls = findShareUrls(item.text, paired);
      if (shareUrls.length === 0 || OTHER_PLUGIN_FENCE.test(item.text)) return undefined;
      return {
        items: [
          { type: "plugin", kind: "review-message", version: 1, data: { text: item.text, shareUrls, role: "assistant" } },
        ],
      };
    },
  },
  {
    id: "review-links-user",
    query: { itemType: "user_message" },
    transform({ item }) {
      const shareUrls = findShareUrls(item.text, paired);
      if (shareUrls.length === 0 || (item.images?.length ?? 0) > 0 || OTHER_PLUGIN_FENCE.test(item.text)) {
        return undefined;
      }
      return {
        items: [
          { type: "plugin", kind: "review-message", version: 1, data: { text: item.text, shareUrls, role: "user" } },
        ],
      };
    },
  },
];

/**
 * Checks a link the person typed against the daemon's paired origins as they are now, not this client's
 * copy, which can lag a pairing or an unpairing. Throws the plain refusal when the link does not count.
 */
export async function checkTypedLink(url: string, askDaemon: () => Promise<{ paired: string[] }>): Promise<void> {
  // Used for this check only: the chat list stays the watch's.
  const now = (await askDaemon()).paired;
  if (!isShareUrl(url, now)) throw new Error(notReviewOriginMessage(url));
}

/**
 * `/review <share link | file.md> [question]`. A share link is checked with the daemon first (see
 * checkTypedLink); one on an origin that does not count is refused with a plain message and opens nothing.
 */
export function reviewCommand(
  panelId: string,
): Extract<PluginClientSlashCommandContribution, { context: "workspace" }> {
  return {
    name: "review",
    description: "Open a Spacedock Review in a side panel: a share link, or a Markdown file to publish",
    argumentHint: "<share-url | file.md> [question]",
    context: "workspace",
    async onSubmit({ args, rpc, workspace, workspaceLayout }) {
      const [target = "", ...rest] = args.split(/\s+/);
      let shareUrl = target.replace(/#.*$/, "");
      if (hasShareShape(shareUrl)) await checkTypedLink(shareUrl, () => rpc(originsRpc, {}));
      if (!hasShareShape(shareUrl)) {
        if (!target) throw new Error("Give a share link or a Markdown file path.");
        const path = target.startsWith("/") ? target : `${workspace.directory.replace(/\/$/, "")}/${target}`;
        const published = await rpc(publishRpc, { path, question: rest.join(" ") || undefined });
        shareUrl = published.shareUrl;
      }
      requestReview(workspace.id, shareUrl);
      workspaceLayout.open({ panelId }, { placement: { type: "beside" } });
    },
  };
}
