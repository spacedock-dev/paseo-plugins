// The card the `spacedock_review_show` agent tool puts in a chat.
import { openExternalUrl, type PluginTimelineItemProps, useAgent, usePaseo } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import type { reviewCardSchema } from "../shared/review";
import { respondedMessage } from "../shared/responded";
import { copyShareLink } from "./copy-link";
import { createResponder, RESPOND_LABELS, respondButton, respondRow } from "./responded";
import { useOpenReview } from "./review-card";
import { Button, lookOf, Mark, Pill, SPACE } from "./ui";

const DECISION_LABEL: Record<string, string> = {
  approve: "Decided · Approve",
  revise: "Decided · Request changes",
  hold: "Decided · Hold decision",
};

export function ReviewCard({
  agentId,
  item,
  timestamp,
  host,
  theme,
  layout,
}: PluginTimelineItemProps<z.output<typeof reviewCardSchema>>) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const open = useOpenReview(workspaceId);
  const look = useMemo(() => lookOf(theme), [theme]);
  const toast = useToast();
  const paseo = usePaseo();
  // Keyed by this card's row id, not by share link: two cards for one review keep their own state, and an
  // unacknowledged send outlives a remount, so a retry reuses its message id. The responder holds the
  // button's state (a remount may find a send still running); each change re-renders the card.
  const [, setChanges] = useState(0);
  const [responder] = useState(() =>
    createResponder({
      send: (text, options) => paseo.agents.ref(agentId).send(text, options),
      onState: () => setChanges((n) => n + 1),
      onError: (message) => toast.error(message),
      row: respondRow(host?.id ?? "", agentId, timestamp, item.data.shareUrl, item.data.rowId),
    }),
  );
  const respond = respondButton(responder.state());
  const c = theme.colors;
  const d = item.data;
  const title = d.title ?? d.question ?? d.documentName ?? "Spacedock Review";
  const facts = [
    d.documentName,
    d.version && d.version !== d.receipt?.version ? `${d.receipt ? "Current " : ""}v${d.version}` : null,
    d.commentCount !== null ? `${d.commentCount} comment${d.commentCount === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.border,
        borderLeftWidth: 3,
        borderLeftColor: look.brand.accent,
        backgroundColor: c.surface1,
        borderRadius: 12,
        paddingHorizontal: layout.compact ? SPACE.lg : SPACE.xl,
        paddingVertical: SPACE.lg,
        gap: SPACE.md,
        marginVertical: SPACE.sm,
        maxWidth: 640,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Mark look={look} size={16} />
        <Text
          style={{
            color: look.brand.ink,
            fontSize: 11,
            fontWeight: "700",
            letterSpacing: 0.8,
            fontFamily: look.brand.mono,
          }}
        >
          SPACEDOCK REVIEW
        </Text>
      </View>
      <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "700", lineHeight: 24, letterSpacing: -0.1 }}>
        {title}
      </Text>
      {d.question && d.question !== title ? (
        <Text style={{ color: c.foreground, fontSize: 14, lineHeight: 21, marginTop: -SPACE.xs }}>{d.question}</Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, rowGap: SPACE.sm, flexWrap: "wrap" }}>
        <Pill
          look={look}
          dot
          text={
            d.decision
              ? (DECISION_LABEL[d.decision] ?? `Decided: ${d.decision}`)
              : "Open · awaiting the owner's decision"
          }
          tone={d.decision ? (d.decision === "approve" ? "good" : "bad") : "brand"}
        />
        <Text style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, fontFamily: look.brand.mono }}>
          {facts.join(" · ")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: SPACE.sm, rowGap: SPACE.sm, flexWrap: "wrap", marginTop: SPACE.xs }}>
        <Button look={look} label="Open in panel" icon="PanelRightOpen" primary onPress={() => open(d.shareUrl)} />
        <Button
          look={look}
          label="Open in browser"
          icon="ExternalLink"
          onPress={() => void openExternalUrl(d.shareUrl)}
        />
        <Button look={look} label="Copy link" icon="Link" onPress={() => void copyShareLink(d.shareUrl, copyText, toast)} />
        <Button
          look={look}
          label={respond.label}
          icon={respond.icon}
          disabled={respond.disabled}
          sizeLabels={RESPOND_LABELS}
          onPress={() => void responder.press(respondedMessage(title, d.shareUrl, d.version))}
        />
      </View>
      {d.receipt ? (
        <View style={{ gap: SPACE.xs, paddingTop: SPACE.md, borderTopWidth: 1, borderTopColor: c.border }}>
          <Text style={{ color: look.brand.ink, fontSize: 14, lineHeight: 20, fontWeight: "700" }}>
            {`Sent v${d.receipt.version} · ${d.receipt.revised ? "Original review link" : "New review link"}`}
          </Text>
          <Text selectable style={{ color: c.foreground, fontSize: 12, lineHeight: 18, fontFamily: look.brand.mono }}>
            {d.shareUrl}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
