import {
  openExternalUrl,
  type PluginWorkspacePanelProps,
  useRpc,
  useSubscription,
  useTabState,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, Markdown, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type LayoutChangeEvent, type ScrollView as NativeScrollView, Pressable, Text, View } from "react-native";
import { z } from "zod";
import {
  cachedReviewRpc,
  commentRpc,
  isBlankQuote,
  openReviewRpc,
  QUOTE_TOO_LONG,
  type LinkRefusal,
  refusalOfMessage,
  refusalSubscription,
  type StoredDocument,
  type ReviewComment,
  type ReviewSnapshot,
} from "../shared/review";
import { commentsByBlock, defaultQuote, type DocBlock, plainText, quoteProblem, rowQuote, sentQuote, splitBlocks, tableRows } from "./blocks";
import { copyShareLink } from "./copy-link";
import { DECIDING } from "../shared/features";
import { DecideControl } from "./decide";
import { ImageBlock, ImageZoom, type ShownImage } from "./doc-image";
import { hasImage } from "./images";
import { HOME_QUERY_KEY, HomeView } from "./home-view";
import { useComposerInset, useComposerScroll } from "./keyboard";
import { claimRequest, markOwnTab, nextTabState, registerSharedTab, requestReview, sharedTabCount, usePendingReview } from "./pending";
import { afterSend, type Focus, isComposing, revealOffset, tapBubble } from "./scroll";
import { sentAgo } from "./sent";
import { dismissUpdated, EMPTY_SWAP, hasUnsent, receive, settle, type Swap, takeWaiting } from "./swap";
import { ago, Button, gutterFor, type Look, lookOf, Pill, READING_WIDTH, SPACE, Segmented, Toolbar } from "./ui";

/**
 * What a Review tab shows and where it has been. `history` holds share links, "" for Home; the last
 * entry is on screen. `shared` marks the one tab every card reuses; `seen` is the newest request
 * the tab has acted on. `own` marks a tab the header button opened on Home (see pending.ts).
 */
const tabStateSchema = z.object({
  history: z.array(z.string()).max(30),
  shared: z.boolean(),
  seen: z.number(),
  own: z.boolean().optional(),
});
type TabState = z.output<typeof tabStateSchema>;
const HOME = "";
const push = (state: TabState, shareUrl: string): TabState =>
  state.history.at(-1) === shareUrl ? state : { ...state, history: [...state.history, shareUrl].slice(-30) };

// Review Web's words for the owner's decision.
const DECISION_LABEL: Record<string, string> = {
  approve: "Decided · Approve",
  revise: "Decided · Request changes",
  hold: "Decided · Hold decision",
};

/** Review Web's facts row: Version N · Rev abc1234 · Sent 5 h ago. Rev and Sent open their exact value. */
function Facts({ look, snapshot }: { look: Look; snapshot: ReviewSnapshot }) {
  const c = look.theme.colors;
  const [open, setOpen] = useState<"rev" | "sent" | null>(null);
  const toggle = (which: "rev" | "sent") => setOpen((now) => (now === which ? null : which));
  const fact = { color: c.foregroundMuted, fontSize: 12, fontFamily: look.brand.mono };
  const link = [fact, { textDecorationLine: "underline" as const, textDecorationStyle: "dotted" as const }];
  const sent = sentAgo(snapshot.publishedAt);
  const parts: ReactNode[] = [<Text key="v" style={fact}>{`Version ${snapshot.version}`}</Text>];
  if (snapshot.artifactSha256) {
    parts.push(
      <Pressable key="r" accessibilityRole="button" accessibilityLabel="Full revision" onPress={() => toggle("rev")}>
        <Text style={link}>{`Rev ${snapshot.artifactSha256.slice(0, 7)}`}</Text>
      </Pressable>,
    );
  }
  if (sent) {
    parts.push(
      <Pressable key="s" accessibilityRole="button" accessibilityLabel="Exact time sent" onPress={() => toggle("sent")}>
        <Text style={link}>{`Sent ${sent}`}</Text>
      </Pressable>,
    );
  }
  const detail =
    open === "rev" && snapshot.artifactSha256
      ? `Revision sha256:${snapshot.artifactSha256}`
      : open === "sent" && snapshot.publishedAt
        ? `Sent ${new Date(snapshot.publishedAt).toLocaleString()}`
        : null;
  return (
    <View style={{ gap: SPACE.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: SPACE.sm }}>
        {parts.flatMap((part, i) => (i === 0 ? [part] : [<Text key={`d${i}`} style={fact}>·</Text>, part]))}
      </View>
      {detail ? (
        <Text selectable style={[fact, { color: c.foreground }]}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

function DecisionPill({ look, snapshot }: { look: Look; snapshot: ReviewSnapshot }) {
  const decision = snapshot.decision?.decision;
  if (!decision) return <Pill look={look} text="Open · awaiting the owner's decision" tone="brand" dot />;
  return (
    <Pill
      look={look}
      text={DECISION_LABEL[decision] ?? `Decided: ${decision}`}
      tone={decision === "approve" ? "good" : "bad"}
      dot
    />
  );
}

/** The decision pill and, with deciding on, the owner's "Decide on the page" or a reader's notice. */
export function DecisionRow({ look, snapshot, open }: { look: Look; snapshot: ReviewSnapshot; open(url: string): void }) {
  return (
    <>
      <DecisionPill look={look} snapshot={snapshot} />
      {DECIDING ? <DecideControl look={look} snapshot={snapshot} open={open} /> : null}
    </>
  );
}

/** Review Web's words for a quote it will not find exactly once. */
const NOT_PLACED = "This comment will not be placed on the web page";

/** The table rows to pick from, the header first; the chosen one carries the comment. */
function RowPicker({
  look,
  rows,
  value,
  onChange,
}: {
  look: Look;
  rows: string[];
  value: number;
  onChange(row: number): void;
}) {
  const c = look.theme.colors;
  return (
    <View style={{ gap: SPACE.xs }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>Row</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs }}>
        {rows.map((text, i) => {
          const on = i === value;
          return (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={i === 0 ? `Header row: ${text}` : `Row ${i}: ${text}`}
              onPress={() => onChange(i)}
              style={{
                maxWidth: 220,
                borderWidth: 1,
                borderRadius: 6,
                borderColor: on ? look.brand.accent : c.border,
                backgroundColor: on ? look.brand.selection : c.surface0,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              <Text numberOfLines={1} style={{ color: on ? look.brand.ink : c.foreground, fontSize: 12 }}>
                {text || " "}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * `hideQuote`: the card sits under its passage in the document view, which shows what it is about,
 * so its quote is not printed there. The Comments tab, with no passage above, keeps every quote.
 */
function CommentCard({ look, comment, hideQuote = false }: { look: Look; comment: ReviewComment; hideQuote?: boolean }) {
  const c = look.theme.colors;
  const role =
    comment.authorKind === "owner"
      ? { text: "owner", tone: "brand" as const }
      : comment.authorKind === "agent"
        ? { text: "agent", tone: "muted" as const }
        : comment.mine
          ? { text: "you", tone: "muted" as const }
          : null;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 10,
        padding: 14,
        gap: SPACE.sm,
        backgroundColor: c.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Text style={{ color: c.foreground, fontWeight: "600", fontSize: 12.5 }}>{comment.author}</Text>
        {role ? <Pill look={look} text={role.text} tone={role.tone} /> : null}
        {comment.earlierVersion ? <Pill look={look} text="earlier version" /> : null}
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: look.brand.mono }}>
          {ago(comment.receivedAt)}
        </Text>
      </View>
      {comment.quote && !hideQuote ? (
        <Text
          style={{
            color: c.foregroundMuted,
            fontStyle: "italic",
            fontSize: 12.5,
            borderLeftWidth: 3,
            borderLeftColor: look.brand.accent,
            paddingLeft: 8,
          }}
        >
          {comment.quote}
        </Text>
      ) : null}
      <Text selectable style={{ color: c.foreground, fontSize: 14, lineHeight: 21 }}>
        {comment.body}
      </Text>
    </View>
  );
}

/** Headings in Spacedock Review's brand colour, as Review Web draws them. */
function Heading({ look, source }: { look: Look; source: string }) {
  const level = /^(#{1,6})\s/.exec(source)?.[1].length ?? 2;
  const size = [22, 18, 16, 15, 14, 14][level - 1];
  return (
    <Text
      selectable
      accessibilityRole="header"
      style={{
        color: look.brand.ink,
        fontSize: size,
        fontWeight: "700",
        lineHeight: size * 1.35,
        marginTop: level <= 2 ? SPACE.xxl : SPACE.xl,
        marginBottom: SPACE.sm,
      }}
    >
      {plainText(source)}
    </Text>
  );
}

function Gutter({ look, count, selected, onPress }: { look: Look; count: number; selected: boolean; onPress(): void }) {
  const { brand, theme } = look;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        count === 0 ? "Comment on this passage" : `${count} ${count === 1 ? "comment" : "comments"} on this passage`
      }
      onPress={onPress}
      style={{ width: 40, alignItems: "center", paddingTop: 6 }}
    >
      {count > 0 ? (
        <View style={{ backgroundColor: brand.accent, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 1 }}>
          <Text style={{ color: brand.onAccent, fontSize: 11, fontWeight: "700" }}>{count}</Text>
        </View>
      ) : (
        <Icon name="MessageSquarePlus" size={15} color={selected ? brand.ink : theme.colors.foregroundMuted} />
      )}
    </Pressable>
  );
}

/** The stored document as a snapshot with nothing reader-dependent: no comments, decision or reviewer. Older than any fresh read. */
function storedSnapshot(doc: StoredDocument): ReviewSnapshot {
  return {
    ...doc,
    fetchedAt: "",
    reviewerName: "",
    publisherAccess: false,
    commentSource: "session",
    publisherReadError: null,
    decideUrl: null,
    comments: [],
    decision: null,
  };
}

/** How often an open panel looks for a new version or comments. */
const REFRESH_MS = 60_000;
const UPDATED_NOTICE_MS = 6_000;

/** A quiet one-line notice under the toolbar, with at most one action. */
function NoticeBar(props: { look: Look; text: string; tone?: "bad"; action?: string; onAction?(): void }) {
  const c = props.look.theme.colors;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.md,
        paddingHorizontal: SPACE.lg,
        paddingVertical: SPACE.sm,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <Text style={{ flex: 1, color: props.tone === "bad" ? c.statusDanger : c.foregroundMuted, fontSize: 13 }}>{props.text}</Text>
      {props.action && props.onAction ? <Button look={props.look} label={props.action} onPress={props.onAction} /> : null}
    </View>
  );
}

/** When each reply's request began, keyed by the reply itself. */
const began = new WeakMap<object, number>();
function started<I, O extends object>(call: (input: I) => Promise<O>): (input: I) => Promise<O> {
  return async (input) => {
    const at = Date.now();
    const result = await call(input);
    began.set(result, at);
    return result;
  };
}
const beganAt = (reply: object, landed: number) => began.get(reply) ?? landed;

export function ReviewPanel({ theme, layout, workspaceId, tab: paseoTab }: PluginWorkspacePanelProps) {
  const [tabState, setTabState] = useTabState(paseoTab, tabStateSchema, { history: [], shared: true, seen: 0 });
  const mountedAt = useRef(Date.now());
  const requested = usePendingReview(workspaceId, paseoTab.id);
  useEffect(
    () => (tabState.shared ? registerSharedTab(workspaceId, paseoTab.id) : undefined),
    [tabState.shared, workspaceId, paseoTab.id],
  );
  useEffect(() => {
    if (tabState.own) markOwnTab(paseoTab.id);
  }, [tabState.own, paseoTab.id]);
  useEffect(() => {
    const next = nextTabState(tabState, requested, {
      tabId: paseoTab.id,
      mountedAt: mountedAt.current,
      sharedTabs: sharedTabCount(workspaceId),
      claim: claimRequest,
    });
    if (next) setTabState(next);
  }, [requested, tabState, setTabState, workspaceId, paseoTab.id]);
  const shareUrl = tabState.history.at(-1) ?? HOME;
  const canGoBack = tabState.history.length > 1;
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  // Only a tab that is shown looks for news: the focused one, or the selected tab of any visible pane
  // (a side pane beside the chat is shown without being focused); a tab kept open underneath another does not.
  const visible = useWorkspaceLayout(
    workspaceId,
    (state) => state.focusedTabId === paseoTab.id || state.panes.some((pane) => pane.activeTabId === paseoTab.id),
  );
  const look = useMemo(() => lookOf(theme), [theme]);
  const c = theme.colors;
  const pad = gutterFor(layout.compact);
  const column = {
    paddingHorizontal: pad,
    maxWidth: READING_WIDTH + pad * 2,
    width: "100%" as const,
    alignSelf: "center" as const,
  };
  const openReview = useRpc(openReviewRpc);
  const sendComment = useRpc(commentRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<"document" | "comments">("document");
  const [focus, setFocus] = useState<Focus>(null);
  const [quote, setQuote] = useState("");
  const [row, setRow] = useState(0);
  const [body, setBody] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [zoom, setZoom] = useState<ShownImage | null>(null);

  const readStored = useRpc(cachedReviewRpc);
  // What was shown last time comes from this computer's own store, with no request to Review.
  const stored = useQuery({
    queryKey: ["spacedock-review-stored", shareUrl],
    queryFn: () => started(readStored)({ shareUrl }),
    enabled: shareUrl.length > 0,
    // Read again on every open: who may see the stored copy can change between two opens.
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    retry: false,
  });
  // Who reads the review now, as the stored read just answered. The fresh read is keyed by it, so a read that
  // another account's panel left pending is never the one this panel waits for.
  const identity = stored.data?.identity ?? null;
  // Every open reloads in the background (a fresh entry in this client's cache does not skip it), and an
  // open panel looks again every minute. A reload never blocks the screen.
  const query = useQuery({
    queryKey: ["spacedock-review", shareUrl, identity ?? ""],
    queryFn: () => started(openReview)({ shareUrl }),
    enabled: shareUrl.length > 0 && !stored.isPending,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: visible ? REFRESH_MS : false,
  });
  // What this panel shows: the stored snapshot, then each fresh one, a new version held back while the
  // person has something unsent. The panel keeps its own, so two panels on a link can differ.
  const [swap, setSwap] = useState<Swap>(EMPTY_SWAP);
  // Whatever this client's cache holds from before this panel opened the link, or from before a refusal, may
  // belong to another account or session: only what arrived since counts.
  const viewStart = useMemo(() => (shareUrl ? Date.now() : 0), [shareUrl]);
  // A refusal belongs to the link it was given for: another link in this panel is not refused by it.
  const [refusedAt, setRefusedState] = useState<{ link: string; at: number; refusal: LinkRefusal } | null>(null);
  const refusedState = refusedAt?.link === shareUrl ? refusedAt : null;
  const floor = Math.max(viewStart, refusedState?.at ?? 0);
  // A reply counts by when its request began, not when it landed: one begun before a refusal never repaints.
  const storedDoc = stored.data && beganAt(stored.data, stored.dataUpdatedAt) >= floor ? stored.data.document : null;
  const freshData = query.data && beganAt(query.data, query.dataUpdatedAt) >= floor ? query.data : undefined;
  // What the person had written, kept when the passage it was on is gone from a new version.
  const [anchorSource, setAnchorSource] = useState<string | null>(null);
  // The quote as the tap set it, to tell an edited one.
  const quoteAtTap = useRef("");
  const [draftKept, setDraftKept] = useState<{ quote: string; body: string } | null>(null);
  // The focus as of now, for a send that finishes after the reader moved to another passage.
  const focusNow = useRef<Focus>(null);
  useEffect(() => {
    focusNow.current = focus;
  }, [focus]);
  const comment = useMutation({
    // `quote` is the exact quote to send, measured and checked as it is.
    mutationFn: (sent: { key: string; quote: string }) =>
      sendComment({
        shareUrl,
        briefingId: snapshot?.briefingId ?? "",
        quote: sent.quote,
        body,
        name: name ?? snapshot?.reviewerName ?? "",
      }),
    onSuccess: (result, sent) => {
      toast.show(`Comment sent as ${result.as}`, { variant: "success" });
      // Only the passage that was sent on closes its composer and drops its draft.
      if (isComposing(focusNow.current, sent.key)) setBody("");
      setFocus((now) => afterSend(now, sent.key));
      void queryClient.invalidateQueries({ queryKey: ["spacedock-review", shareUrl] });
    },
  });

  const unsent = hasUnsent(focus, body, comment.isPending, quote !== quoteAtTap.current);
  // What is shown is worked out in this render, from what this panel showed and what has arrived, so a new
  // read never waits a frame; the effect keeps it for the next render. Receiving the same read twice changes nothing.
  const folded = useMemo(() => {
    let next = swap;
    if (storedDoc) next = receive(next, storedSnapshot(storedDoc), unsent);
    if (freshData) next = receive(next, freshData, unsent);
    // What was unsent is sent or dropped: a version that waited shows now.
    return settle(next, unsent);
  }, [swap, storedDoc, freshData, unsent]);
  useEffect(() => setSwap(folded), [folded]);
  const snapshot = folded.shown?.shareUrl === shareUrl ? folded.shown : null;
  // The stored document stands in until the fresh read lands; what depends on who reads comes only from that.
  const storedOnly = Boolean(snapshot) && !freshData;
  const commentsLoading = storedOnly && !query.isError;
  const blocks = useMemo(() => splitBlocks(snapshot?.document ?? ""), [snapshot?.document]);
  // The passage a draft is on is found by its text: a new version that put another passage at the same
  // position does not select it.
  const selected = focus ? (blocks.find((b) => b.key === focus.key && b.source === anchorSource) ?? null) : null;
  // Worked out once per document and comment list, not on every keystroke in the composer.
  const listed = useMemo(() => commentsByBlock(blocks, snapshot?.comments ?? []), [blocks, snapshot?.comments]);
  const openCount = selected ? (listed.get(selected.key)?.length ?? 0) : 0;
  const problem = useMemo(() => (selected ? quoteProblem(blocks, selected, quote) : null), [selected, blocks, quote]);
  const quoteTooLong = problem === "too-long";
  const notPlaced = problem === "not-placed";

  // A reveal scrolls the selected passage, with the comments shown under it, back into view above the
  // composer when it is cut off, as revealOffset decides: one that fits is shown whole, from the edge that was
  // cut off; one taller than the view shows its top, unless it already fills the view. Every passage
  // shows its comments, selected or not; only the selected one is scrolled to. The ScrollView's height
  // (already short of the composer) comes from its layout, the offset from its scroll events, and the
  // passage's place is measured against the scroll content when needed: a layout event alone misses a
  // passage that moved without changing size.
  const scrollRef = useRef<NativeScrollView>(null);
  const contentRef = useRef<View>(null);
  const selectedRow = useRef<View>(null);
  const viewportHeight = useRef(0);
  const scrollOffset = useRef(0);
  const reveal = useCallback(() => {
    const row = selectedRow.current;
    const content = contentRef.current;
    if (!row || !content) return;
    row.measureLayout(content, (_x, blockY, _width, blockHeight) => {
      const y = revealOffset({
        blockY,
        blockHeight,
        viewportHeight: viewportHeight.current,
        offset: scrollOffset.current,
        margin: SPACE.lg,
      });
      if (y === null) return;
      scrollOffset.current = y;
      scrollRef.current?.scrollTo({ y, animated: true });
    });
  }, []);
  // A reveal is scheduled on selection, the composer opening or closing, and the selected passage's
  // comment count changing (after Send, or a refresh that brings one). A change to another passage's
  // comments does not by itself schedule one. The selected row's own layout event (onLayout below) and
  // the ScrollView's also run a reveal.
  useEffect(() => reveal(), [reveal, focus?.key, focus?.composing, openCount]);
  // On a phone the panel is padded above the keyboard while the composer is open. Opening or closing
  // the keyboard changes the ScrollView's height, and its layout event reruns the reveal then, with
  // the height the keyboard leaves (an effect here would still read the old one).
  const keyboard = useComposerInset(Boolean(selected && focus?.composing));
  // The composer's own ScrollView keeps the focused field in view as the keyboard shrinks it.
  const fields = useComposerScroll(keyboard.native, Boolean(selected && focus?.composing));

  useEffect(() => {
    if (folded.updatedTo === null) return;
    const timer = setTimeout(() => setSwap(dismissUpdated), UPDATED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [folded.updatedTo]);
  // A document with another passage where the selected one was: follow the passage if it moved, else keep
  // what was written and let the person pick where it goes.
  useEffect(() => {
    if (!focus || anchorSource === null || selected) return;
    const moved = blocks.filter((b) => b.source === anchorSource);
    if (moved.length === 1) {
      setFocus({ key: moved[0].key, composing: focus.composing });
      return;
    }
    setFocus(null);
    // What was written, the edited quote with it, stays recoverable.
    if (body.trim() !== "" || quote !== quoteAtTap.current) setDraftKept({ quote, body });
  }, [focus, anchorSource, selected, blocks, body, quote]);
  // Coming back to a shown tab, or to the app, looks again.
  const { refetch } = query;
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current && shareUrl) void refetch();
    wasVisible.current = visible;
  }, [visible, refetch, shareUrl]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && shareUrl) void refetch();
    });
    return () => sub.remove();
  }, [refetch, shareUrl]);
  // A refusal that cannot pass ends what was stored and what this panel shows.
  const current = query.isError ? refusalOfMessage(String(query.error?.message ?? "")) : null;
  // It stays until a read newer than it arrives: a later failed refresh does not bring the document back.
  const refusal = current?.stop ? current : (refusedState?.refusal ?? null);
  const refused = Boolean(refusal?.stop);
  const refuseHere = useCallback(
    (link: string, found: LinkRefusal) => {
      setRefusedState((now) => (now?.link === link ? now : { link, at: Date.now(), refusal: found }));
      setSwap(EMPTY_SWAP);
    },
    [],
  );
  useEffect(() => {
    if (current?.stop) refuseHere(shareUrl, current);
  }, [current, shareUrl, refuseHere]);
  // Another panel's read found the link refused: this one stops showing it at once, without its own check.
  useSubscription(refusalSubscription, {}, (event) => {
    const found = refusalOfMessage(event.message);
    if (found?.stop && event.link === shareUrl) refuseHere(shareUrl, found);
  });
  // A newer read than the refusal ends it.
  useEffect(() => {
    if (refusedState && freshData && !current?.stop) setRefusedState(null);
  }, [refusedState, freshData, current]);

  const go = (url: string) => {
    setFocus(null);
    setZoom(null);
    setTab("document");
    setTabState(push(tabState, url));
  };
  const goHome = shareUrl ? () => go(HOME) : undefined;
  const goBack = canGoBack
    ? () => {
        setFocus(null);
        setZoom(null);
        setTabState({ ...tabState, history: tabState.history.slice(0, -1) });
      }
    : undefined;
  const openBeside = (url: string) => {
    requestReview(workspaceId, url, "new");
    workspaceLayout.open({ panelId: "review" }, { placement: { type: "beside" }, intent: "new" });
  };

  if (!shareUrl) {
    const homeRefreshing = queryClient.isFetching({ queryKey: HOME_QUERY_KEY }) > 0;
    const homeData = queryClient.getQueryState(HOME_QUERY_KEY);
    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        <Toolbar
          look={look}
          title="Spacedock Review"
          synced={homeData?.dataUpdatedAt ? ago(new Date(homeData.dataUpdatedAt).toISOString()) : null}
          refreshing={homeRefreshing}
          onBack={goBack}
          onRefresh={() => void queryClient.invalidateQueries({ queryKey: HOME_QUERY_KEY })}
        />
        <HomeView look={look} compact={layout.compact} onOpen={go} />
      </View>
    );
  }
  if (!refused && !(query.isError && !snapshot) && !snapshot) {
    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        <Toolbar look={look} crumb="Reviews" title="Opening…" refreshing onBack={goBack} onHome={goHome} />
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Loading />
        </View>
      </View>
    );
  }
  if (refused || !snapshot) {
    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        <Toolbar
          look={look}
          crumb="Reviews"
          title={refusal?.label ?? "Could not open"}
          onBack={goBack}
          onHome={goHome}
          onRefresh={() => void query.refetch()}
        />
        <View style={{ padding: pad, gap: SPACE.md }}>
          {refusal ? (
            <>
              <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "700" }}>{refusal.label}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 14, lineHeight: 20 }}>{refusal.text}</Text>
            </>
          ) : (
            <Text style={{ color: c.statusDanger, fontSize: 13 }}>
              {String(query.error?.message ?? "Could not open the review.")}
            </Text>
          )}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {refusal?.stop ? (
              goHome ? (
                <Button look={look} label="Reviews" icon="House" onPress={goHome} />
              ) : null
            ) : (
              <Button look={look} label="Try again" icon="RotateCcw" onPress={() => void query.refetch()} />
            )}
            <Button
              look={look}
              label="Open in browser"
              icon="ExternalLink"
              onPress={() => void openExternalUrl(shareUrl)}
            />
          </View>
        </View>
      </View>
    );
  }

  const pickRow = (block: DocBlock, index: number) => {
    setRow(index);
    const exact = rowQuote(blocks, block, index).exact;
    quoteAtTap.current = exact;
    setQuote(exact);
  };
  const tap = (block: DocBlock) => {
    // Nothing is written on a document whose comments have not arrived yet.
    if (storedOnly) return;
    const next = tapBubble(focus, block.key);
    if (next) {
      setAnchorSource(block.source);
      setDraftKept(null);
      // A table comment is on one row, the first under the header until another is picked.
      if (block.kind === "table") pickRow(block, Math.min(1, tableRows(block).length - 1));
      else {
        quoteAtTap.current = defaultQuote(block);
        setQuote(quoteAtTap.current);
      }
      // A draft still being sent belongs to the passage it was written on, not to this one.
      if (comment.isPending && next.key !== focus?.key) setBody("");
      comment.reset();
    }
    setFocus(next);
  };

  // On a phone the composer's fields always sit in a ScrollView, so the keyboard coming up changes no
  // element above the focused field (that would remount it and drop the keyboard), and its buttons take a
  // tap with the keyboard up. It scrolls the focused field into view (useComposerScroll).
  const scrollOnPhone = (content: ReactNode) =>
    keyboard.native ? (
      <ScrollView {...fields.scrollProps} style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
        {content}
      </ScrollView>
    ) : (
      content
    );

  return (
    <View
      {...keyboard.panelProps}
      style={{ flex: 1, backgroundColor: c.surface0, ...(keyboard.inset > 0 ? { paddingBottom: keyboard.inset } : {}) }}
    >
      <Toolbar
        look={look}
        crumb="Reviews"
        title={snapshot.documentName}
        synced={query.dataUpdatedAt ? ago(new Date(query.dataUpdatedAt).toISOString()) : null}
        refreshing={query.isFetching}
        onBack={goBack}
        onHome={goHome}
        onRefresh={() => void query.refetch()}
        onCopyLink={() => void copyShareLink(shareUrl, copyText, toast)}
        onNewTab={() => openBeside(snapshot.shareUrl)}
      />

      {folded.waiting ? (
        <NoticeBar look={look} text={`v${folded.waiting.version} available`} action="Show" onAction={() => setSwap(takeWaiting)} />
      ) : folded.updatedTo !== null ? (
        <NoticeBar look={look} text={`Updated to v${folded.updatedTo}`} />
      ) : null}
      {draftKept && !focus ? (
        <NoticeBar
          look={look}
          text="Your draft is kept; its passage is not in this version. Tap a passage to continue it."
          action="Copy draft"
          onAction={() => void copyText(draftKept.body.trim() === "" ? draftKept.quote : `${draftKept.quote}\n\n${draftKept.body}`)}
        />
      ) : null}
      {commentsLoading ? <NoticeBar look={look} text="Loading comments…" /> : null}
      {query.isError ? (
        <NoticeBar
          look={look}
          tone="bad"
          text={String(query.error?.message ?? "Could not refresh the review.")}
          action="Try again"
          onAction={() => void query.refetch()}
        />
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: SPACE.xxxl }}
        scrollEventThrottle={32}
        onScroll={(e) => {
          scrollOffset.current = e.nativeEvent.contentOffset.y;
        }}
        onLayout={(e: LayoutChangeEvent) => {
          viewportHeight.current = e.nativeEvent.layout.height;
          reveal();
        }}
      >
        <View ref={contentRef}>
          <View style={[column, { paddingTop: SPACE.xxl, gap: SPACE.md }]}>
            <Text
              selectable
              style={{
                color: c.foreground,
                fontSize: layout.compact ? 19 : 22,
                fontWeight: "700",
                lineHeight: layout.compact ? 26 : 30,
                letterSpacing: -0.2,
              }}
            >
              {snapshot.question ?? snapshot.documentName}
            </Text>
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, rowGap: SPACE.sm, flexWrap: "wrap" }}
            >
              <DecisionRow look={look} snapshot={snapshot} open={(url) => void openExternalUrl(url)} />
            </View>
            <Facts look={look} snapshot={snapshot} />
            <View
              style={{ marginTop: SPACE.sm, paddingBottom: SPACE.lg, borderBottomWidth: 1, borderBottomColor: c.border }}
            >
              <Segmented
                look={look}
                value={tab}
                onChange={(v) => {
                  setTab(v);
                  if (v === "comments") setFocus(null);
                }}
                options={[
                  { value: "document", label: "Document" },
                  { value: "comments", label: `Comments ${snapshot.comments.length}` },
                ]}
              />
            </View>
          </View>

          {tab === "document" ? (
            <View style={[column, { paddingTop: SPACE.sm }]}>
              {blocks.map((block) => {
                const on = listed.get(block.key) ?? [];
                const isSelected = selected?.key === block.key;
                return (
                  <View
                    key={block.key}
                    ref={isSelected ? selectedRow : undefined}
                    onLayout={isSelected ? reveal : undefined}
                    style={{
                      flexDirection: "row",
                      borderRadius: 8,
                      paddingLeft: SPACE.md,
                      marginLeft: -SPACE.md,
                      paddingVertical: SPACE.xs,
                      marginVertical: 2,
                      backgroundColor: isSelected ? look.brand.selection : "transparent",
                      borderLeftWidth: 3,
                      borderLeftColor: isSelected ? look.brand.accent : "transparent",
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      {block.kind === "heading" ? (
                        <Heading look={look} source={block.source} />
                      ) : block.kind === "text" && hasImage(block.source) ? (
                        <ImageBlock look={look} source={block.source} images={snapshot.images ?? []} onZoom={setZoom} />
                      ) : (
                        <Markdown>{block.source}</Markdown>
                      )}
                      {on.length > 0 ? (
                        <View style={{ gap: SPACE.md, marginTop: SPACE.sm, marginBottom: SPACE.md }}>
                          {on.map((cm, i) => (
                            <CommentCard key={cm.id ?? i} look={look} comment={cm} hideQuote />
                          ))}
                        </View>
                      ) : null}
                    </View>
                    <Gutter
                      look={look}
                      count={on.length}
                      selected={isSelected}
                      onPress={() => tap(block)}
                    />
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={[column, { paddingTop: SPACE.xl, gap: SPACE.md }]}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {snapshot.commentSource === "publisher"
                  ? "Every reviewer's comments. This computer published this review."
                  : "Your comments, and others' when the owner shares them."}
              </Text>
              {snapshot.publisherReadError ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  {`Could not list every comment: ${snapshot.publisherReadError}`}
                </Text>
              ) : null}
              {snapshot.comments.length === 0 ? (
                <Text style={{ color: c.foreground, fontSize: 13 }}>
                  {snapshot.publisherReadError ? "No comments visible in this session." : "No comments yet."}
                </Text>
              ) : null}
              {snapshot.comments.map((cm, i) => (
                <CommentCard key={cm.id ?? i} look={look} comment={cm} />
              ))}
              {snapshot.decision?.reason ? (
                <View
                  style={{ borderWidth: 1, borderColor: look.brand.accent, borderRadius: 10, padding: 14, gap: SPACE.xs }}
                >
                  <Text style={{ color: look.brand.ink, fontWeight: "700", fontSize: 12.5 }}>Owner's reason</Text>
                  <Text style={{ color: c.foreground, fontSize: 13.5 }}>{snapshot.decision.reason}</Text>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>

      {selected && focus?.composing ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: c.border,
            backgroundColor: c.surface1,
            paddingVertical: SPACE.lg,
            // With the keyboard up, a composer taller than the room above it shrinks to that room (the
            // reading view above gives way first) and its fields scroll inside.
            ...(keyboard.up ? { flexShrink: 1 } : {}),
          }}
        >
          {scrollOnPhone(
            <View style={[column, { gap: SPACE.md }]}>
              {selected.kind === "table" ? (
                <RowPicker
                  look={look}
                  rows={tableRows(selected)}
                  value={row}
                  onChange={(i) => pickRow(selected, i)}
                />
              ) : null}
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>Quote — trim it to the words you mean</Text>
              <TextInput
                {...fields.focusProps("quote")}
                {...fields.layoutProps("quote")}
                style={[inputStyle(look), { maxHeight: 160 }]}
                value={quote}
                onChangeText={setQuote}
                multiline
              />
              {quoteTooLong ? (
                <Text style={{ color: c.statusDanger, fontSize: 12.5 }}>{QUOTE_TOO_LONG}</Text>
              ) : notPlaced ? (
                <Text style={{ color: c.statusWarning, fontSize: 12.5 }}>{NOT_PLACED}</Text>
              ) : null}
              <TextInput
                {...fields.focusProps("body")}
                {...fields.layoutProps("body")}
                // With a phone's keyboard up a long comment scrolls inside the field, so the composer keeps
                // its place above the keyboard; without one (and on the web) the field grows as before.
                style={[inputStyle(look), keyboard.up ? { minHeight: 84, maxHeight: 160 } : { minHeight: 84 }]}
                value={body}
                onChangeText={setBody}
                placeholder="Your comment"
                placeholderTextColor={c.foregroundMuted}
                multiline
                autoFocus
              />
              {comment.isError ? (
                <Text style={{ color: c.statusDanger, fontSize: 12.5 }}>{comment.error.message}</Text>
              ) : null}
              <View {...fields.layoutProps("as")} style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>as</Text>
                <TextInput
                  {...fields.focusProps("as")}
                  style={[inputStyle(look), { flex: 1, minWidth: 100, paddingVertical: 7 }]}
                  value={name ?? snapshot.reviewerName}
                  onChangeText={setName}
                  accessibilityLabel="Comment as"
                />
                <Button look={look} label="Cancel" onPress={() => setFocus(null)} />
                <Button
                  look={look}
                  label={comment.isPending ? "Sending…" : "Send"}
                  icon="Send"
                  primary
                  disabled={
                    comment.isPending || !body.trim() || isBlankQuote(sentQuote(selected, quote)) || quoteTooLong
                  }
                  onPress={() => comment.mutate({ key: selected.key, quote: sentQuote(selected, quote) })}
                />
              </View>
            </View>
          )}
        </View>
      ) : (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: c.border,
            backgroundColor: c.surface1,
            paddingVertical: SPACE.md,
          }}
        >
          <View style={[column, { flexDirection: "row", alignItems: "center", gap: SPACE.md }]}>
            <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12.5 }} numberOfLines={1}>
              Commenting as{" "}
              <Text style={{ color: c.foreground, fontWeight: "600" }}>{name ?? snapshot.reviewerName}</Text> · tap a
              bubble to comment
            </Text>
          </View>
        </View>
      )}
      {zoom ? <ImageZoom look={look} image={zoom} onClose={() => setZoom(null)} /> : null}
    </View>
  );
}

function inputStyle(look: Look) {
  const c = look.theme.colors;
  return {
    color: c.foreground,
    backgroundColor: c.surface0,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    lineHeight: 20,
  };
}
