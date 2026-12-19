import { useComposers, usePaseo, useRpc, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { correctionLimit, correctionRpc, registerRpc, sessionBinding } from "../shared/compass";
import { Panel } from "./Panel";
import type { Snapshot, Target } from "./project";
import type { Check, Reading, Result } from "./types";

type PanelView = typeof Panel;
type Props = ComponentProps<PanelView>;
type Schedule = typeof setTimeout;
type Cursor = { epoch: string; seq: number };
type Draft = { cursor?: Cursor; sent: boolean; retryCopy?: boolean };

// The phone unmounts Explorer before the reader can send. Keep only a
// timeline position per check, in memory on the device that inserted it.
const drafts = new WeakMap<PluginPaseoApi, Map<string, Draft>>();

const copyTimeoutMs = 3000;

function clock() {
  let time_zone = "";
  try {
    time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    // Compass can draw local times from the offset alone.
  }
  return { time_zone, utc_offset_minutes: 0 - new Date().getTimezoneOffset() };
}

function useSent(paseo: PluginPaseoApi, agentId: string, draft?: Draft) {
  const [sent, setSent] = useState(draft?.sent);
  useEffect(() => {
    if (!draft?.cursor || draft.sent) return;
    let stopped = false;
    let timer: ReturnType<Schedule>;
    const timeline = paseo.agents.ref(agentId).timeline;
    const mark = draft;
    async function read(cursor: Cursor) {
      try {
        const page = await timeline.refetch({ direction: "after", cursor, limit: 50 });
        if (stopped) return;
        if (page.agentId === agentId && page.epoch === cursor.epoch && !page.error && !page.reset) {
          if (page.entries.some(e => e.seqStart > cursor.seq && e.item.type === "user_message")) {
            mark.sent = true;
            setSent(true);
            return;
          }
          cursor = page.endCursor ?? cursor;
          mark.cursor = cursor;
        }
      } catch {
        // A reconnect can resume from the same position.
      }
      if (!stopped) timer = setTimeout(() => void read(cursor), 2000);
    }
    void read(draft.cursor);
    return () => { stopped = true; clearTimeout(timer); };
  }, [paseo, agentId, draft]);
  return sent;
}

type Stored = Extract<Result, { answer: "stored" }>;
type Offer = Props & {
  data: Reading;
  check: Stored | Extract<Check, { kind: "stale" }>;
  target: Target;
  binding: string;
  evidence: string;
  revision: number;
  checked_at: number | null;
  scope: string;
  onStale?: () => void;
};

function SteerBack({ data, check, target: { agentId, workspaceId }, binding, evidence, revision, checked_at, scope, onStale, ...props }: Offer) {
  const compose = useRpc(correctionRpc);
  const register = useRpc(registerRpc);
  const paseo = usePaseo();
  const toast = useToast();
  const [composer] = useComposers({ agentId });
  const [draft, setDraft] = useState(() => drafts.get(paseo)?.get(scope));
  // This component is keyed by the stored check. A new press digest alone
  // must not fetch another preview and invalidate its receipt.
  const [previewBinding] = useState(binding);
  const sent = useSent(paseo, agentId, draft);
  const [suggestion, setSuggestion] = useState("");
  const [refused, setRefused] = useState<Reading["steerRefusal"]>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(false);
  const copyTimer = useRef<ReturnType<Schedule> | undefined>(undefined);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    if (draft && !draft.retryCopy) return;
    async function preview() {
      const answer = await compose({ workspaceId, agentId, binding: previewBinding, evidence, revision, checked_at, ...clock() });
      if (!active.current) return;
      if (answer.state === "out-of-date") onStale?.();
      if (answer.state !== "correction") return;
      // Entry objects identify evidence on the board. They are not draft text.
      const starter = answer.starter?.trim() ? answer.starter : undefined;
      const text = starter && Array.from(starter).length <= correctionLimit
        ? starter : answer.parts.filter(part => typeof part === "string").join("");
      if (text.trim() && Array.from(text).length <= correctionLimit) {
        if (draft) draft.retryCopy = false;
        setSuggestion(text);
      }
    }
    // A missing preview leaves the rest of the check available.
    void preview().catch(() => {});
  }, [compose, workspaceId, agentId, previewBinding, evidence, revision, checked_at, draft, onStale]);

  async function copySuggestion(text: string) {
    // The host can't cancel a clipboard write. Only the race reports its outcome.
    try {
      await Promise.race([
        copyText(text),
        new Promise<never>((_, reject) => {
          copyTimer.current = setTimeout(() => reject(new Error("Copy timed out")), copyTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(copyTimer.current);
      copyTimer.current = undefined;
    }
  }

  async function apply(put: boolean) {
    if (!active.current || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const answer = await register({ workspaceId, agentId, binding, evidence, revision, checked_at,
        ...(data.provider === "claude" && { text: suggestion }) }).catch(() => undefined);
      if (!active.current) return;
      if (answer?.state !== "registered") {
        if (answer?.state === "out-of-date") onStale?.();
        // Refresh remounts this check. Fetch a new preview (and Codex
        // receipt) for Copy without losing the inserted draft's cursor.
        if (draft) draft.retryCopy = true;
        setRefused(put ? "composer" : "copy");
        return;
      }
      if (!put) {
        await copySuggestion(suggestion);
        if (!active.current) return;
        toast.show("Copied the suggested message");
        return;
      }

      const timeline = paseo.agents.ref(agentId).timeline;
      const tail = await timeline.refetch({ direction: "tail", limit: 1 }).catch(() => undefined);
      if (!active.current) return;
      const cursor = tail && tail.agentId === agentId && !tail.error ?
        tail.endCursor ?? { epoch: tail.epoch, seq: 0 } : undefined;
      composer.insertText(suggestion);
      const mark = { cursor, sent: false };
      const saved = drafts.get(paseo) ?? new Map<string, Draft>();
      if (saved.size >= 100) saved.delete(saved.keys().next().value!);
      saved.set(scope, mark);
      drafts.set(paseo, saved);
      setDraft(mark);
      if (!props.compact) void composer.focus().catch(() => {});
    } catch {
      if (!active.current) return;
      toast.error(put ? "Paseo couldn't put the message in the composer." : "Paseo couldn't copy the suggested message.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <Panel {...props} data={{
    ...data, session: { ...data.session, check: { ...check, steer: suggestion } },
    steerRefusal: refused,
    correction: sent ? "sent" : draft ? "composer" : undefined,
    actions: data.actions && { ...data.actions, put: composer && !pending ? () => apply(true) : undefined,
      copy: pending ? undefined : () => apply(false) },
  }} />;
}

export function LivePanel({ data, snapshot, target, ...props }: Props & { snapshot?: Snapshot; target: Target; onStale?: () => void }) {
  if (snapshot && "session" in data && !data.edit && !data.session.blocked && data.session.goal.kind === "saved") {
    const { check, goal } = data.session;
    const earlier = check.kind === "stale" && !snapshot.panel.drift_view.unsettled;
    const stored = check.kind === "result" && check.answer === "stored" && !check.estimate;
    if ((earlier || stored) && check.departures?.length && data.evidenceKey) {
      const { binding, panel } = snapshot;
      const revision = goal.revision ?? 0;
      const scope = JSON.stringify([sessionBinding(binding), revision, panel.checked_at, data.evidenceKey]);
      return <SteerBack key={scope} scope={scope} {...props} data={data} check={check}
        target={target} binding={binding} evidence={data.evidenceKey} revision={revision} checked_at={panel.checked_at} />;
    }
  }
  return <Panel {...props} data={data} />;
}
