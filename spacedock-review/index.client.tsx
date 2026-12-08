import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ReviewMessage, reviewMessageSchema } from "./client/review-card";
import { openHome, REVIEW_PANEL_ID } from "./client/open";
import { addHeaderButtons } from "./client/header-buttons";
import { ReviewTabIcon } from "./client/tab-icon";
import { ReviewPanel } from "./client/review-panel";
import { ReviewCard } from "./client/show-card";
import { PairCard, PairCardOff } from "./client/pair-card";
import { PAIRING_AND_DECIDING } from "./shared/features";
import { PAIR_CARD_KIND, pairCardSchema } from "./shared/pair";
import { reviewCommand, reviewLinkTransformers, watchPairedOrigins } from "./client/links";
import { REVIEW_CARD_KIND, reviewCardSchema } from "./shared/review";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: REVIEW_PANEL_ID,
    title: "Review",
    icon: ReviewTabIcon,
    locations: ["workspace", "explorer"],
    Component: ReviewPanel,
  });

  // Messages that hold a review link get an "Open review" card; see client/links.ts.
  const [assistantLinks, userLinks] = reviewLinkTransformers;
  client.addTimelineTransformer(assistantLinks);
  client.addTimelineTransformer(userLinks);
  const stopWatching = watchPairedOrigins(client);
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

  // The pairing card the spacedock_review_pair agent tool appends. With pairing off (0.1.0), a card
  // already stored in a chat draws nothing and follows no session.
  client.addTimelineRenderer({
    kind: PAIR_CARD_KIND,
    version: 1,
    schema: pairCardSchema,
    Component: PAIRING_AND_DECIDING ? PairCard : PairCardOff,
  });

  client.addSlashCommand(reviewCommand(REVIEW_PANEL_ID));

  // Every workspace header gets a Spacedock Review button that opens Home in the main area.
  const removeButtons = addHeaderButtons(client, (workspaceId) => ({
    title: "Spacedock Review",
    icon: ReviewTabIcon,
    behavior: { kind: "action", onPress: () => openHome(client.workspaceLayout(workspaceId), workspaceId) },
  }));

  return () => {
    removeButtons();
    stopWatching();
  };
}
