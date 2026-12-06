// Renders a chat message that holds a Spacedock Review share link. Paseo's Markdown opens links
// itself and offers no click hook, so a passage that holds a review link is drawn here with
// React Native Text: pressing the link opens the Review tab instead of the browser. Every other
// passage still goes through Paseo's Markdown.
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, type PluginTimelineItemProps, useAgent, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { createContext, type ReactNode, useCallback, useContext } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { isShareUrl } from "../shared/review";
import { splitBlocks } from "./blocks";
import { requestReview } from "./pending";

export const REVIEW_PANEL_ID = "review";

export const reviewMessageSchema = z.object({
  text: z.string(),
  shareUrls: z.array(z.string()),
  role: z.enum(["assistant", "user"]).default("assistant"),
});

const OpenReview = createContext<(shareUrl: string) => void>(() => {});

export function useOpenReview(workspaceId: string | null): (shareUrl: string) => void {
  const layout = useWorkspaceLayout(workspaceId ?? "");
  return useCallback(
    (shareUrl: string) => {
      if (!workspaceId) {
        void openExternalUrl(shareUrl);
        return;
      }
      requestReview(workspaceId, shareUrl);
      layout.open({ panelId: REVIEW_PANEL_ID }, { placement: { type: "beside" } });
    },
    [layout, workspaceId],
  );
}

const shareUrlOf = (url: string) => url.replace(/[.,;:!?]+$/, "").replace(/#.*$/, "");

/** `code`, **bold**, *em*, [text](url) and bare URLs, as nested Text. */
function InlineText({ text, theme }: { text: string; theme: PluginTheme }) {
  const open = useContext(OpenReview);
  const c = theme.colors;
  const parts: ReactNode[] = [];
  const token =
    /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)<>\]]+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = token.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [whole, code, bold, em, label, href, bare] = match;
    if (code) {
      parts.push(
        <Text key={key++} style={{ fontFamily: "monospace", backgroundColor: c.surface2, fontSize: 13 }}>
          {code.slice(1, -1)}
        </Text>,
      );
    } else if (bold) {
      parts.push(
        <Text key={key++} style={{ fontWeight: "700" }}>
          {bold.slice(2, -2)}
        </Text>,
      );
    } else if (em) {
      parts.push(
        <Text key={key++} style={{ fontStyle: "italic" }}>
          {em.slice(1, -1)}
        </Text>,
      );
    } else {
      let url = href ?? bare ?? whole;
      let trail = "";
      if (bare) {
        url = shareUrlOf(bare);
        trail = bare.slice(url.length);
      }
      const review = isShareUrl(shareUrlOf(url));
      parts.push(
        <Text
          key={key++}
          accessibilityRole="link"
          accessibilityHint={review ? "Opens the review in a side panel" : undefined}
          onPress={() => (review ? open(shareUrlOf(url)) : void openExternalUrl(url))}
          style={{ color: c.accent, textDecorationLine: "underline" }}
        >
          {label ?? url}
        </Text>,
      );
      if (trail) parts.push(trail);
    }
    last = match.index + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** One Markdown passage that holds a review link, drawn as Text so the link is ours to press. */
function LinkedPassage({ source, theme }: { source: string; theme: PluginTheme }) {
  const c = theme.colors;
  const heading = /^(#{1,6})\s+(.*)$/.exec(source);
  if (heading) {
    const size = [24, 20, 18, 16, 15, 15][heading[1].length - 1];
    return (
      <Text selectable style={{ color: c.foreground, fontSize: size, fontWeight: "700", marginVertical: 6 }}>
        <InlineText text={heading[2]} theme={theme} />
      </Text>
    );
  }
  const lines = source.split("\n").map((line) => {
    const item = /^(\s*)(?:[-*+]|(\d+[.)]))\s+(.*)$/.exec(line);
    if (item) return `${"  ".repeat(Math.floor(item[1].length / 2))}${item[2] ?? "•"} ${item[3]}`;
    return line.replace(/^\s*>\s?/, "");
  });
  return (
    <Text selectable style={{ color: c.foreground, fontSize: 15, lineHeight: 22, marginVertical: 4 }}>
      <InlineText text={lines.join("\n")} theme={theme} />
    </Text>
  );
}

function MessageBody({ text, theme }: { text: string; theme: PluginTheme }) {
  const out: ReactNode[] = [];
  let pending: string[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    out.push(<Markdown key={`m${out.length}`}>{pending.join("\n\n")}</Markdown>);
    pending = [];
  };
  for (const block of splitBlocks(text)) {
    const fenced = block.kind === "code" || block.kind === "mermaid";
    const hasReview = !fenced && /https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/r\/[A-Za-z0-9_-]+/.test(block.source);
    if (!hasReview) {
      pending.push(block.source);
      continue;
    }
    flush();
    out.push(<LinkedPassage key={`l${out.length}`} source={block.source} theme={theme} />);
  }
  flush();
  return <>{out}</>;
}

function ReviewChip({ shareUrl, theme }: { shareUrl: string; theme: PluginTheme }) {
  const open = useContext(OpenReview);
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        borderRadius: 8,
        padding: 10,
        marginTop: 6,
        flexWrap: "wrap",
      }}
    >
      <Icon name="FileSearch" size={18} color={c.accent} />
      <View style={{ flex: 1, minWidth: 160 }}>
        <Text style={{ color: c.foreground, fontWeight: "600" }}>Spacedock Review</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
          {shareUrl}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open review inline"
        onPress={() => open(shareUrl)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          backgroundColor: c.accent,
          borderRadius: 6,
          paddingHorizontal: 12,
          paddingVertical: 6,
        }}
      >
        <Icon name="PanelRightOpen" size={14} color={c.accentForeground} />
        <Text style={{ color: c.accentForeground, fontWeight: "600" }}>Open review</Text>
      </Pressable>
    </View>
  );
}

export function ReviewMessage({
  agentId,
  item,
  theme,
  layout,
}: PluginTimelineItemProps<z.output<typeof reviewMessageSchema>>) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const open = useOpenReview(workspaceId);
  const c = theme.colors;
  const body = (
    <>
      <MessageBody text={item.data.text} theme={theme} />
      {item.data.shareUrls.map((shareUrl) => (
        <ReviewChip key={shareUrl} shareUrl={shareUrl} theme={theme} />
      ))}
    </>
  );
  return (
    <OpenReview.Provider value={open}>
      {item.data.role === "user" ? (
        <View style={{ alignItems: "flex-end" }}>
          <View
            style={{
              maxWidth: layout.compact ? "92%" : "80%",
              backgroundColor: c.surface2,
              borderRadius: 12,
              paddingHorizontal: 14,
              paddingVertical: 8,
            }}
          >
            {body}
          </View>
        </View>
      ) : (
        <View>{body}</View>
      )}
    </OpenReview.Provider>
  );
}
