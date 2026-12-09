// Review Home for this computer: the reviews its rr device published and the ones opened in Paseo.
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PAIRING } from "../shared/features";
import { type PairOverview, pairOverviewSubscription, pairStartRpc } from "../shared/pair";
import { hasShareShape, type HomeRow, homeRpc, originsRpc, REVIEW_ORIGIN } from "../shared/review";
import { SHARE_PREFIX } from "../shared/review-paths";
import { copyShareLink } from "./copy-link";
import { checkTypedLink } from "./links";
import { PairBlock } from "./pair-card";
import { pairedLine } from "./pair-view";
import { ago, Button, gutterFor, type Look, READING_WIDTH, SectionLabel, SPACE, ToolButton, until } from "./ui";

export const HOME_QUERY_KEY = ["spacedock-review", "home"] as const;

/** Case-insensitive match on title and file name, folded like Review Web's Home search. */
function matches(row: HomeRow, keyword: string): boolean {
  const k = keyword.normalize("NFKC").toLowerCase().trim();
  if (!k) return true;
  return [row.title, row.documentName].some((v) => v?.normalize("NFKC").toLowerCase().includes(k));
}

/**
 * One review on Home. Pressing the row opens the review; the icon beside it copies the share link and opens
 * nothing. A revoked or expired row has no copy icon, because its link no longer works. The state is the one
 * Home last fetched: a row that expires while Home stays open keeps its icon until the next fetch.
 */
export function Row({
  look,
  row,
  onOpen,
  onCopy,
  compact = false,
}: {
  look: Look;
  row: HomeRow;
  onOpen(shareUrl: string): void;
  onCopy(shareUrl: string): void;
  /** Home's narrow layout, as on a phone. */
  compact?: boolean;
}) {
  const c = look.theme.colors;
  const shareId = row.shareUrl.split(SHARE_PREFIX)[1] ?? row.shareUrl;
  // The facts line is the file name, then the age and the expiry, which never shrink. On a compact Home
  // each of the three is its own item in a wrapping row: what does not fit moves whole to the next line,
  // so at the narrowest the age and the expiry each take a line, and the file name keeps the first.
  // Otherwise the line stays one line and the file name is cut short. Either way, only the file name is
  // ever cut.
  const whenParts = [
    row.source === "published" ? ago(row.createdAt) : row.openedAt ? `opened ${ago(row.openedAt)}` : null,
    row.state === "revoked" ? "revoked" : row.state === "expired" ? "expired" : until(row.expiresAt),
  ].filter((part): part is string => Boolean(part));
  const when = whenParts.join(" · ");
  const factStyle = { color: c.foregroundMuted, fontSize: 12, fontFamily: look.brand.mono };
  const published = row.source === "published";
  const name = row.title ?? shareId;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}`}
        onPress={() => onOpen(row.shareUrl)}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          gap: SPACE.md,
          alignItems: "flex-start",
          paddingHorizontal: SPACE.md,
          paddingVertical: SPACE.md,
          borderRadius: 10,
          opacity: row.state === "active" ? 1 : 0.5,
          backgroundColor: pressed || hovered ? c.surface1 : "transparent",
        })}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 9,
            backgroundColor: published ? look.brand.tint : c.surface2,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name={published ? "FileText" : "ExternalLink"}
            size={17}
            color={published ? look.brand.ink : c.foregroundMuted}
          />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: SPACE.xs }}>
          <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", lineHeight: 20 }} numberOfLines={2}>
            {row.title ?? `Untitled review · ${shareId}`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", minWidth: 0 }}>
            {/* The separator sits where it survives: on a compact Home at the end of the item before it,
                so a wrapped line never starts with it; otherwise at the start of the age, as the name may
                be cut. No-break spaces: a plain space at the edge of a text is dropped on the web. */}
            {row.documentName ? (
              <Text style={[factStyle, { flexShrink: 1 }]} numberOfLines={1}>
                {compact && when ? `${row.documentName}\u00a0·\u00a0` : row.documentName}
              </Text>
            ) : null}
            {compact
              ? whenParts.map((part, i) => (
                  <Text key={i} style={[factStyle, { flexShrink: 0 }]} numberOfLines={1}>
                    {i < whenParts.length - 1 ? `${part}\u00a0·\u00a0` : part}
                  </Text>
                ))
              : when ? (
                  <Text style={[factStyle, { flexShrink: 0 }]} numberOfLines={1}>
                    {row.documentName ? `\u00a0· ${when}` : when}
                  </Text>
                ) : null}
          </View>
        </View>
      </Pressable>
      {row.state === "active" ? (
        <ToolButton look={look} icon="Link" label={`Copy link to ${name}`} onPress={() => onCopy(row.shareUrl)} />
      ) : null}
    </View>
  );
}

type HomeProps = { look: Look; compact: boolean; onOpen(shareUrl: string): void };

/** Home's pairing state, present only with pairing on: pair.overview, the last start error, and start. */
interface HomePairing extends PairOverview {
  error: string | null;
  start(): void;
}

/** Home's line about this computer. Without pairing it names no origin and no account. */
export function accountLine(paired: readonly string[] | undefined, pairing: Pick<HomePairing, "accounts"> | null): string {
  if (!pairing || !paired) return "This computer";
  return pairedLine(paired, pairing.accounts);
}

export function HomeView(props: HomeProps) {
  return PAIRING ? <PairingHome {...props} /> : <HomeLayout {...props} pairing={null} />;
}

/** Home with pairing on: follows pair.overview for the live session's block and each origin's account. */
function PairingHome(props: HomeProps) {
  const queryClient = useQueryClient();
  const startPair = useRpc(pairStartRpc);
  const [pair, setPair] = useState<PairOverview>({ accounts: [], current: null });
  const [pairError, setPairError] = useState<string | null>(null);
  useSubscription(pairOverviewSubscription, {}, (next) => {
    // A pairing that just finished: Home's paired list is read again.
    if (next.accounts.length !== pair.accounts.length) void queryClient.invalidateQueries({ queryKey: HOME_QUERY_KEY });
    setPair(next);
  });
  const pairing: HomePairing = {
    ...pair,
    error: pairError,
    start: () => {
      setPairError(null);
      startPair({}).catch((e: unknown) => setPairError(e instanceof Error ? e.message : String(e)));
    },
  };
  return <HomeLayout {...props} pairing={pairing} />;
}

function HomeLayout({ look, compact, onOpen, pairing }: HomeProps & { pairing: HomePairing | null }) {
  const c = look.theme.colors;
  const listHome = useRpc(homeRpc);
  const home = useQuery({ queryKey: HOME_QUERY_KEY, queryFn: () => listHome({}), staleTime: 30_000 });
  const askOrigins = useRpc(originsRpc);
  const toast = useToast();
  const onCopy = (shareUrl: string) => void copyShareLink(shareUrl, copyText, toast);
  const [keyword, setKeyword] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  // Which Open is current: typing and each Open move it on, so the answer to an older Open is dropped.
  // Held in state, not a ref: one object for the life of Home, changed in place.
  const [openRequest] = useState({ current: 0 });
  const typedLink = keyword.trim().replace(/#.*$/, "");
  const rows = useMemo(() => (home.data?.rows ?? []).filter((r) => matches(r, keyword)), [home.data, keyword]);
  const published = rows.filter((r) => r.source === "published");
  const opened = rows.filter((r) => r.source === "opened");
  const pad = gutterFor(compact);
  const column = {
    paddingHorizontal: pad,
    maxWidth: READING_WIDTH + pad * 2,
    width: "100%" as const,
    alignSelf: "center" as const,
  };

  // The live session's block, or "Pair this computer" while the public service is not paired.
  const pairingBlock = (pair: HomePairing, paired: readonly string[] | undefined): ReactNode =>
    pair.current ? (
      <View style={[column, { marginTop: SPACE.lg }]}>
        <PairBlock
          key={pair.current.sessionId}
          look={look}
          sessionId={pair.current.sessionId}
          origin={pair.current.origin}
        />
      </View>
    ) : paired && !paired.includes(REVIEW_ORIGIN) ? (
      <View style={[column, { marginTop: SPACE.lg, flexDirection: "row" }]}>
        <Button look={look} label="Pair this computer" icon="Link" onPress={pair.start} />
      </View>
    ) : null;

  const section = (title: string, list: HomeRow[]) =>
    list.length === 0 ? null : (
      <View style={[column, { marginTop: SPACE.xxl }]}>
        <View style={{ marginBottom: SPACE.sm }}>
          <SectionLabel look={look}>{title}</SectionLabel>
        </View>
        <View style={{ marginHorizontal: -SPACE.md, gap: 2 }}>
          {list.map((row) => (
            <Row key={row.shareUrl} look={look} row={row} onOpen={onOpen} onCopy={onCopy} compact={compact} />
          ))}
        </View>
      </View>
    );

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: SPACE.xxxl }}>
      <View style={[column, { paddingTop: SPACE.xxl, gap: SPACE.xs }]}>
        <Text style={{ color: c.foreground, fontSize: 22, fontWeight: "700", letterSpacing: -0.2 }}>Reviews</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
          {accountLine(home.data?.paired, pairing)}
        </Text>
      </View>
      {pairing ? pairingBlock(pairing, home.data?.paired) : null}
      {pairing?.error ? (
        <Text style={[column, { color: c.statusDanger, fontSize: 13, marginTop: SPACE.sm }]}>{pairing.error}</Text>
      ) : null}
      <View style={[column, { marginTop: SPACE.xl, flexDirection: "row", gap: SPACE.sm, alignItems: "center" }]}>
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: SPACE.sm,
            borderWidth: 1,
            borderColor: c.border,
            borderRadius: 10,
            paddingHorizontal: SPACE.md,
            backgroundColor: c.surface1,
          }}
        >
          <Icon name="Search" size={15} color={c.foregroundMuted} />
          <TextInput
            style={{ flex: 1, color: c.foreground, paddingVertical: 10, fontSize: 13.5 }}
            value={keyword}
            onChangeText={(text) => {
              openRequest.current += 1;
              setKeyword(text);
              setLinkError(null);
            }}
            placeholder="Search titles and files, or paste a share link"
            placeholderTextColor={c.foregroundMuted}
            autoCapitalize="none"
          />
        </View>
        {hasShareShape(typedLink) ? (
          <Button
            look={look}
            label="Open"
            primary
            onPress={() => {
              // Asks the daemon which origins count now; a link that does not count shows why.
              setLinkError(null);
              const request = ++openRequest.current;
              const current = () => request === openRequest.current;
              checkTypedLink(typedLink, () => askOrigins({})).then(
                () => {
                  if (current()) onOpen(typedLink);
                },
                (error: unknown) => {
                  if (current()) setLinkError(error instanceof Error ? error.message : String(error));
                },
              );
            }}
          />
        ) : null}
      </View>
      {linkError ? (
        <Text style={[column, { color: c.statusDanger, fontSize: 13, marginTop: SPACE.md }]}>{linkError}</Text>
      ) : null}
      {home.isPending ? (
        <View style={{ padding: SPACE.xxxl, alignItems: "center" }}>
          <Loading />
        </View>
      ) : home.isError ? (
        <Text style={[column, { color: c.statusDanger, fontSize: 13, marginTop: SPACE.xl }]}>{home.error.message}</Text>
      ) : (
        <>
          {home.data.listError ? (
            <Text style={[column, { color: c.statusWarning, fontSize: 12.5, marginTop: SPACE.lg }]}>
              Could not reach Spacedock Review; showing what this computer remembers.
            </Text>
          ) : null}
          {section("Published from this computer", published)}
          {section("Opened in Paseo", opened)}
          {rows.length === 0 && !hasShareShape(typedLink) ? (
            // A pasted share link hides the rows but says nothing about them: Open answers for the link.
            <Text style={[column, { color: c.foregroundMuted, fontSize: 13.5, lineHeight: 20, marginTop: SPACE.xxl }]}>
              {keyword ? "Nothing matches." : "No reviews yet. Publish one with /review <file.md>, or paste a share link above."}
            </Text>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}
