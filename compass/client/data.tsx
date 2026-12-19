import { useAgent, useRpc, useSubscription, useWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { Text, View } from "react-native";
import { cancelRpc, departureLines, keepRpc, pressRpc, saveRpc, sessionBinding, watch, type Panel as BoardPanel, type PanelEvent, type PressResult } from "../shared/compass";
import { LivePanel } from "./SteerBack";
import { eligibilityStep, policyProblem, problem } from "./problems";
import { jobNotice, project, running, type Snapshot, type Target } from "./project";
import type { Check, Problem, Reading } from "./types";

type Props = Pick<PluginWorkspacePanelProps, "theme" | "layout">;
const remembered = z.object({ workspaceId: z.string(), agentId: z.string() });
type Job = NonNullable<BoardPanel["reading_job"]> & { already?: boolean };
type ActionMessage = { attempt: Attempt } & (
  | Extract<Check, { kind: "stopped" }>
  | { kind: "refused" }
  | { kind: "policy"; problem: Problem; rechecked?: boolean }
);
type Edit = {
  text: string; revision: number; scope: string; conflict?: boolean; error?: string;
  reloading?: boolean; compare?: boolean;
};

type Identity = { scope: string; revision: number; jobId?: string; policy?: Problem };
type Attempt = Identity & {
  checkedAt: number | null;
  failure?: string;
  press?: boolean;
  keep?: boolean;
};

// A watch repeats the last withheld reading even if a later press was
// refused before a job could start. Compare with what that press saw.
function failureKey({ panel: { session }, stopped }: Snapshot) {
  return stopped && JSON.stringify([stopped, session.annotation_reading_withheld_at,
    session.annotation_reading_withheld_reason, session.annotation_reading_withheld]);
}

function newerCheck({ panel }: Snapshot, attempt: Attempt) {
  return panel.checked_at != null && (attempt.checkedAt == null || panel.checked_at > attempt.checkedAt);
}

function identity({ panel, port, binding }: Snapshot): Identity {
  const { harness, sid, resume_id, annotation_revision } = panel.session;
  return {
    scope: JSON.stringify([port, sessionBinding(binding), harness, sid, resume_id]),
    revision: annotation_revision ?? 0,
    jobId: panel.reading_job?.id,
    policy: policyProblem(panel.reading_reason, panel.retry_at),
  };
}

function Message({ theme, children }: Props & { children: string }) {
  return (
    <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground }}>{children}</Text>
    </View>
  );
}

// The host does not reopen a failed stream. Remount just the read, keeping
// the editor and any outstanding press outside the subscription lifetime.
function Watch({ target, receive, retry }: {
  target: Target; receive: (event: PanelEvent) => void; retry: () => void;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { status } = useSubscription(watch, target, event => {
    if (mounted.current) receive(event);
  });
  useEffect(() => {
    if (status !== "error" && status !== "closed") return;
    const timer = setTimeout(retry, 2000);
    return () => clearTimeout(timer);
  }, [status, retry]);
  return null;
}

function Live({ theme, layout, target, title, provider, status }: Props & {
  target: Target; title: string; provider: string; status?: string;
}) {
  const press = useRpc(pressRpc);
  const cancel = useRpc(cancelRpc);
  const save = useRpc(saveRpc);
  const keep = useRpc(keepRpc);
  const liveKeep = useRef<(() => void) | undefined>(undefined);
  const [refusal, setRefusal] = useState<{ scope: string; revision: number; message: string }>();
  const [generation, setGeneration] = useState(0);
  // Fence the old subscription immediately, even before React runs cleanup.
  const stream = useRef(0);
  const refresh = useCallback(() => setGeneration(++stream.current), []);
  const current = useRef<Identity | undefined>(undefined);
  const [event, setEvent] = useState<PanelEvent>();
  const reviewScope = useRef<string | undefined>(undefined);
  const [privacy, setPrivacy] = useState({ binding: "", open: false, changed: false });
  const [edit, setEdit] = useState<Edit>();
  const [override, setOverride] = useState<ActionMessage>();
  const [notice, setNotice] = useState<Extract<Check, { kind: "job" }>["notice"]>();
  const [job, setJob] = useState<Job>();
  const [pending, setPending] = useState(false);
  const busy = useRef<Attempt | undefined>(undefined);
  const livePress = useRef<(() => void) | undefined>(undefined);
  const [priorFailure, setPriorFailure] = useState<Attempt["failure"]>();
  const previous = useRef(status);
  useEffect(() => {
    const ended = previous.current === "running" && status === "idle";
    previous.current = status;
    if (!ended) return;
    const timer = setTimeout(refresh, 2000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  function receive(next: PanelEvent) {
    if (generation === stream.current) applyEvent(next);
  }

  function applyEvent(next: PanelEvent) {
    const pendingPress = busy.current;
    const previous = current.current ?? (pendingPress?.keep ? pendingPress : undefined);
    const incoming = next.state === "panel" ? identity(next) : undefined;
    const same = incoming && previous && incoming.scope === previous.scope;
    if (same && incoming.revision < previous.revision) return;
    // Invalidate retained callbacks before React commits this watch update.
    liveKeep.current = undefined;
    livePress.current = undefined;
    const revised = !same || previous.revision !== incoming.revision;
    const newJob = incoming?.jobId !== previous?.jobId;
    const settled = next.state === "panel" && next.panel.drift_view.state !== "unavailable" &&
      next.panel.drift_view.unsettled === false && next.panel.drift_view.unsettled_count === 0;
    const completed = pendingPress?.press && next.state === "panel" && (newerCheck(next, pendingPress) ||
      (next.stopped && failureKey(next) !== pendingPress.failure));
    // A failed poll says nothing about a pending Keep or a previous refusal.
    // The board can settle the messages without changing the goal revision.
    const replaced = revised || newJob;
    if (pendingPress?.keep ? incoming && (replaced || settled) : replaced || completed) {
      busy.current = undefined;
      setPending(false);
    }
    if (replaced) setPriorFailure(undefined);
    if (incoming) setRefusal(old => old && (old.scope !== incoming.scope || old.revision !== incoming.revision ||
      incoming.jobId || settled) ? undefined : old);
    current.current = incoming;
    setEvent(next);
    // A changed press clears the active identity, but the reload still
    // needs to compare disclosures for the same session.
    const reviewing = incoming && incoming.scope === reviewScope.current;
    if (incoming) reviewScope.current = undefined;
    if (next.state === "panel") setPrivacy(old => {
      if (!same && !reviewing) return { binding: next.binding, open: false, changed: false };
      return old.binding === next.binding ? old : { ...old, binding: next.binding, changed: true };
    });
    const watched = next.state === "panel" && next.panel.reading_job;
    setJob(old => !replaced && old?.already && watched ? { ...watched, already: true } : undefined);
    if (revised || (newJob && incoming?.jobId)) setOverride(undefined);
    else if (next.state === "panel") setOverride(old => {
      if (old && newerCheck(next, old.attempt)) return undefined;
      if (old?.kind === "policy") {
        // One read may already have been in flight when the press was refused.
        if (old.rechecked || incoming?.policy) return undefined;
        return { ...old, rechecked: true };
      }
      if (old?.kind === "stopped" && incoming?.policy) return undefined;
      if (old?.attempt.failure === failureKey(next)) return old;
      if (next.stopped && old?.kind === "stopped" && old.action === "retry") return undefined;
      return old;
    });
    // A poll may change the phase or the next route, not the disclosure of
    // the check already in progress.
    const published = watched ? jobNotice(watched, next.panel.reading_route) : undefined;
    setNotice(old => replaced ? published : old ?? published);
    if (incoming) setEdit(old => {
      if (!old || old.scope !== incoming.scope || !old.reloading) return old;
      return { text: old.text, scope: old.scope, revision: incoming.revision, compare: true };
    });
  }

  function matches({ scope, revision, jobId }: Identity) {
    return current.current?.scope === scope && current.current.revision === revision && current.current.jobId === jobId;
  }

  // Each reply owns a single request slot. Replacing the session, revision or
  // job releases it so even a late rejection cannot clear a newer request.
  async function once<T>(issued: Attempt, run: () => Promise<T>, apply: (answer: T, attempt: Attempt) => void) {
    if (busy.current || !matches(issued)) return;
    if (issued.press) {
      if (livePress.current !== actions?.check || !livePress.current) return;
      livePress.current = undefined;
      // A watch can deliver a new binding while What is sent is closed.
      // Show the new disclosure on this press and wait for a fresh one.
      if (privacy.changed) {
        setPrivacy({ ...privacy, open: true, changed: !privacy.open });
        if (!privacy.open) return;
      }
      setPriorFailure(issued.failure);
    }
    const token = { ...issued };
    busy.current = token;
    setPending(true);
    try {
      const answer = await run();
      if (busy.current === token) apply(answer, token);
    } catch {
      if (busy.current !== token) return;
      if (edit) setEdit({ ...edit, error: "Compass couldn't confirm the save." });
      else if (!current.current?.policy) setOverride({ attempt: token, kind: "stopped", reason: "Compass couldn't confirm the action.", action: "Refresh" });
    } finally {
      if (busy.current === token) {
        busy.current = undefined;
        setPending(false);
      }
    }
  }

  function reading(data: Reading, snapshot: Snapshot): Reading {
    const { panel, binding } = snapshot;
    const { session } = data;
    const blocked = override?.kind === "policy" ? override.problem : session.blocked;
    const bound = { ...target, binding };
    const { scope, revision } = identity(snapshot);
    const active = job ?? panel.reading_job;
    const keepError = refusal?.message;
    const review = !blocked && !active && !edit && !override && !keepError ? session.keep : undefined;
    const issued = { scope, revision, jobId: active?.id, checkedAt: panel.checked_at, failure: failureKey(snapshot) };
    let check = job ? running(job, job.already) : session.check;
    // A policy can arrive by RPC or by watch. Keep saved results and any
    // newly recorded failure, but don't attribute the last attempt to it.
    if (blocked && priorFailure && priorFailure === issued.failure) {
      if (check.kind === "stopped") check = { kind: "unchecked" };
      if (check.kind === "stale") check = { ...check, reason: undefined };
    }
    const changed = edit && edit.scope !== scope;
    const conflict = edit && (edit.conflict || edit.revision !== revision);
    const reload = () => {
      setEdit(edit && conflict && !changed ? { ...edit, reloading: true } : undefined);
      setOverride(undefined);
      setRefusal(undefined);
      setEvent(undefined);
      refresh();
    };
    function stopped(attempt: Attempt, reason: string, action: "Refresh" | "Reload goal" | "retry" = "Refresh") {
      if (attempt.press && current.current?.policy) return;
      setOverride({ attempt, kind: "stopped", reason, action });
    }
    function follow(answer: PressResult, attempt: Attempt) {
      if (answer.state === "running" || answer.state === "in-flight") {
        if (!answer.job) return stopped(attempt, "Compass is busy with another check.");
        const next = { ...answer.job, notice: answer.state === "running" ? answer.notice ?? answer.job.notice : answer.job.notice };
        current.current = { scope, revision, jobId: next.id };
        setRefusal(undefined);
        setJob({ ...next, already: answer.state === "in-flight" });
        setNotice(jobNotice(next, panel.reading_route));
        setOverride(undefined);
        refresh();
      } else if (answer.state === "adoption-refused") {
        setOverride({ attempt, kind: "refused" });
      } else if (answer.state === "revision-changed") {
        stopped(attempt, "The goal changed before the check started.", "Reload goal");
      } else if (answer.state === "failed" || answer.state === "cancelled") {
        stopped(attempt, answer.state === "cancelled" ? "Check cancelled." :
          eligibilityStep(answer.reason) ?? "Compass couldn't start the check.", "retry");
      } else {
        const policy = policyProblem(answer.state, answer.retry_at);
        if (policy) setOverride({ attempt, kind: "policy", problem: policy });
        else {
          if (answer.state === "changed") reviewScope.current = attempt.scope;
          applyEvent(answer);
        }
      }
    }

    const goal = panel.session.annotation_goal;
    const keepGoal = review && goal && !pending ? function submit() {
      if (liveKeep.current !== submit) return;
      liveKeep.current = undefined;
      void once({ ...issued, keep: true }, () => keep({ ...bound, goal, review }).catch(() => undefined), answer => {
        if (answer?.state === "kept") reload();
        else setRefusal({ scope, revision, message: answer?.reason || "Compass couldn't confirm your choice." });
      });
    } : undefined;

    // A held press must not inherit a replacement handler on a watch update.
    const evidenceKey = JSON.stringify([panel.drift_view.departures, departureLines(panel.drift_view),
      "departures" in check ? check.departures : undefined]);
    const displayed = { ...session, keep: review, keepError };
    return {
      ...data, session: override?.kind === "refused" ? { ...displayed, goal: { kind: "refused", bindingWhy: session.goal.bindingWhy } } :
        override?.kind === "stopped" ? { ...displayed, check: override, step: undefined, lines: undefined } :
        { ...displayed, blocked, checksLeft: override?.kind === "policy" ? undefined : session.checksLeft,
          check: check.kind === "job" ? { ...check, notice } : check },
      edit: changed ? { text: "", changed } : edit && { ...edit, conflict, pending, awaiting: edit.conflict && edit.revision === revision },
      checkKey: JSON.stringify([binding, revision, panel.checked_at, evidenceKey]), evidenceKey,
      privacyOpen: privacy.open,
      privacyChanged: privacy.changed,
      actions: {
        togglePrivacy: () => setPrivacy(old => ({
          ...old, open: !privacy.open,
          // Closing can acknowledge only the disclosure that was on screen.
          changed: privacy.open && binding === old.binding ? false : old.changed,
        })),
        edit: pending ? undefined : () => {
          if (busy.current) return;
          liveKeep.current = undefined;
          setEdit({ text: "text" in session.goal ? session.goal.text : "", revision, scope });
        },
        keep: keepGoal,
        change: text => {
          if (!busy.current && !current.current?.jobId) setEdit(old => old && { ...old, text, error: undefined });
        },
        discard: () => { if (!busy.current) setEdit(undefined); },
        refresh: reload,
        save: pending || active || !edit || changed || conflict ? undefined : () => once(issued,
          () => save({
            ...bound, revision: edit.revision, goal: edit.text,
            ...(panel.session.harness === "claude" && { expected_resume_id: panel.session.resume_id }),
          }), result => {
            if (result.state === "saved") {
              current.current = { scope, revision: result.revision, jobId: undefined };
              reload();
            } else if (result.state === "revision-changed" || result.state === "changed") {
              if (result.revision != null) current.current = { ...issued, revision: result.revision };
              setEdit({ ...edit, conflict: true });
              refresh();
            } else if (result.state === "save-refused" && result.reason) {
              setEdit({ ...edit, error: result.reason });
            } else setEdit({ ...edit, error: "Compass couldn't save this goal." });
          }),
        check: pending || active || blocked || session.destinationSetup || session.unsettled ? undefined : () => once({ ...issued, press: true },
          () => press({ ...bound, revision, ...(session.goal.kind === "draft" && { adopt: true }) }), follow),
        cancel: pending || !active || active.cancelling ? undefined : () => once(issued,
          () => cancel({ ...bound, job: active.id }), (result, attempt) => {
            if (result.state === "cancelling") {
              setJob({ ...active, cancelling: true });
              refresh();
            } else if (result.state === "not-running") stopped(attempt, "The check already stopped.");
            else stopped(attempt, "Compass couldn't cancel the check.");
          }),
      },
    };
  }

  const data = event?.state === "panel" ? project(event, target, title) :
    event && { title, provider, problem: problem(event.state) };
  const displayed = data && "session" in data && event?.state === "panel" ? reading(data, event) : data;
  const actions = displayed && "session" in displayed ? displayed.actions : undefined;
  useLayoutEffect(() => {
    livePress.current = actions?.check;
    liveKeep.current = actions?.keep;
    return () => { livePress.current = undefined; liveKeep.current = undefined; };
  }, [actions]);
  return <>
    <Watch key={generation} target={target} receive={receive} retry={refresh} />
    {displayed ? <LivePanel target={target} onStale={refresh} snapshot={event?.state === "panel" ? event : undefined}
      key={event?.state === "panel" ? identity(event).scope : undefined}
      theme={theme} compact={layout.compact} data={displayed} /> :
      <Message theme={theme} layout={layout}>Reading Compass…</Message>}
  </>;
}

export function CompassPanel({ theme, layout, workspaceId, tab }: PluginWorkspacePanelProps) {
  const { focused, visible } = useWorkspaceLayout(workspaceId, state => ({
    focused: state.tabs.find(t => t.id === state.focusedTabId)?.params.agentId,
    visible: state.explorer.visible && state.panes.some(p => p.kind === "explorer" && p.activeTabId === tab.id),
  }));
  // The phone can unmount Explorer. Persist only the tab's workspace and
  // agent keys, never a goal, disclosure or board response.
  const last = remembered.safeParse(tab.state).data;
  const { setState, setTitle } = tab;
  const agentId = typeof focused === "string" ? focused : last?.workspaceId === workspaceId ? last.agentId : "";
  useEffect(() => {
    if (typeof focused === "string" && (last?.agentId !== focused || last.workspaceId !== workspaceId)) {
      setState({ workspaceId, agentId: focused });
    }
  }, [workspaceId, focused, last?.workspaceId, last?.agentId, setState]);
  const agent = useAgent(agentId, a => ({ title: a.title, status: a.status, provider: a.provider }));
  const title = agentId && (agent?.title || agentId);
  useEffect(() => { setTitle(title ? "Compass · " + title : null); }, [title, setTitle]);
  if (!visible) return null;
  if (!agentId) return <Message theme={theme} layout={layout}>Open an agent tab to see its progress.</Message>;
  return <Live key={JSON.stringify([workspaceId, agentId])} theme={theme} layout={layout}
    target={{ workspaceId, agentId }} title={title} provider={agent?.provider ?? ""} status={agent?.status} />;
}
