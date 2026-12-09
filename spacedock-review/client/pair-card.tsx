// The pairing card the `spacedock_review_pair` agent tool puts in a chat, and the same live block on
// Home. The code is shown; the link never is: it is only the argument of openExternalUrl when the person
// presses "Open Spacedock Review to pair".
import {
  openExternalUrl,
  type PluginTimelineItemProps,
  useAgent,
  useRpc,
  useSubscription,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { pairAgainRpc, pairCancelRpc, type PairCardData, pairCheckRpc, type PairView, pairWatchSubscription } from "../shared/pair";
import { openHome } from "./open";
import { blockSession, describePair, hostOf, openPairLink, retryDelay, timerStep } from "./pair-view";
import { Button, type Look, lookOf, Mark, Pill, SPACE } from "./ui";

/** The live pairing state of one session, following a "Get a new link" to the new session. */
export function PairBlock({
  look,
  sessionId: firstId,
  origin,
  onHome,
}: {
  look: Look;
  sessionId: string;
  origin: string;
  onHome?: () => void;
}) {
  const c = look.theme.colors;
  const [followed, setFollowed] = useState({ given: firstId, id: firstId });
  // A new session given from outside (Home's current pairing changed) replaces the one followed.
  const current = blockSession(followed, firstId);
  if (current !== followed) setFollowed(current);
  const sessionId = current.id;
  const setSessionId = (id: string) => setFollowed({ given: firstId, id });
  const [, setTick] = useState(0);
  const [view, setView] = useState<PairView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRpc(pairCancelRpc);
  const check = useRpc(pairCheckRpc);
  const again = useRpc(pairAgainRpc);
  const sub = useSubscription(pairWatchSubscription, { sessionId, origin }, (next) => {
    if (next.nextSessionId && next.nextSessionId !== sessionId) setSessionId(next.nextSessionId);
    else setView(next);
  });
  const shown = view && view.sessionId === sessionId ? view : null;
  // One reading of the clock for both, so the button and its redraw timer always agree.
  const now = Date.now();
  const display = shown ? describePair(shown, now) : null;
  // A refusal that asked to wait: draw again when "Get a new link" may be pressed. A long wait is
  // armed in steps; each redraw arms the next one.
  const wait = shown ? retryDelay(shown, now) : null;
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => setTick((t) => t + 1), timerStep(wait));
    return () => clearTimeout(timer);
  }, [wait, sessionId]);
  const run = (action: Promise<unknown>) => {
    setError(null);
    action.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  if (sub.status === "error" || sub.status === "closed") {
    return <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Lost the connection to this computer.</Text>;
  }
  if (!shown || !display) {
    return <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Getting a pairing code…</Text>;
  }
  return (
    <View style={{ gap: SPACE.md }}>
      <View style={{ flexDirection: "row" }}>
        <Pill look={look} dot text={display.status} tone={display.tone} />
      </View>
      {display.code ? (
        <Text
          selectable
          accessibilityLabel={`Pairing code ${display.code}`}
          style={{ color: c.foreground, fontSize: 28, fontWeight: "700", letterSpacing: 3, fontFamily: look.brand.mono }}
        >
          {display.code}
        </Text>
      ) : null}
      {display.hint ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{display.hint}</Text>
      ) : null}
      {error ? <Text style={{ color: c.statusDanger, fontSize: 13 }}>{error}</Text> : null}
      {display.actions.length > 0 ? (
        <View style={{ flexDirection: "row", gap: SPACE.sm, flexWrap: "wrap" }}>
          {display.actions.map((action) => {
            switch (action) {
              case "open":
                return (
                  <Button
                    key={action}
                    look={look}
                    primary
                    icon="ExternalLink"
                    label="Open Spacedock Review to pair"
                    onPress={() => {
                      if (!openPairLink(shown, openExternalUrl)) setError("Spacedock Review gave an unexpected address; nothing was opened.");
                    }}
                  />
                );
              case "cancel":
                return <Button key={action} look={look} label="Cancel" onPress={() => run(cancel({ sessionId }))} />;
              case "check":
                return <Button key={action} look={look} primary label="Check again" onPress={() => run(check({ sessionId }))} />;
              case "again":
                return (
                  <Button
                    key={action}
                    look={look}
                    primary
                    label="Get a new link"
                    disabled={display.againDisabled}
                    onPress={() => run(again({ sessionId }).then((next) => setSessionId(next.sessionId)))}
                  />
                );
              case "home":
                return onHome ? <Button key={action} look={look} label="Open Home" onPress={onHome} /> : null;
            }
          })}
        </View>
      ) : null}
    </View>
  );
}

export function PairCard({ agentId, item, theme, layout }: PluginTimelineItemProps<PairCardData>) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const workspaceLayout = useWorkspaceLayout(workspaceId ?? "");
  const look = useMemo(() => lookOf(theme), [theme]);
  const c = theme.colors;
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
        <Text style={{ color: look.brand.ink, fontSize: 11, fontWeight: "700", letterSpacing: 0.8, fontFamily: look.brand.mono }}>
          SPACEDOCK REVIEW
        </Text>
      </View>
      <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "700", lineHeight: 24 }}>
        Pair this computer · {hostOf(item.data.origin)}
      </Text>
      <PairBlock
        look={look}
        sessionId={item.data.sessionId}
        origin={item.data.origin}
        onHome={workspaceId ? () => openHome(workspaceLayout, workspaceId) : undefined}
      />
    </View>
  );
}

/** A pairing card while pairing is off: it draws nothing and subscribes to nothing. */
export function PairCardOff(_props: PluginTimelineItemProps<PairCardData>) {
  return null;
}
