import { useAgent, useRpc, useSubscription, useWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Text, View } from "react-native";
import { cancelRpc, pressRpc, saveRpc, watch, type Panel as BoardPanel, type PanelEvent, type PressResult } from "../shared/compass";
import { Panel } from "./Panel";
import { policyProblem, problem } from "./problems";
import { jobNotice, project, running, type Snapshot, type Target } from "./project";
import type { Check, Problem, Reading } from "./types";

type Props = Pick<PluginWorkspacePanelProps, "theme" | "layout">;
const remembered = z.object({ workspaceId: z.string(), agentId: z.string() });
const refusals = new Map([
  ["settling", "Wait for the session to settle before checking again."],
  ["stop-settling", "Wait for the session to finish recording the turn."],
  ["turn-stop", "Wait for the agent to finish a turn."],
  ["idle-unknown", "Compass can't tell whether the agent has finished."],
  ["unobservable", "Compass can't observe the end of this turn."],
  ["revision-after-end", "The goal changed after the session ended."],
]);
type Job = NonNullable<BoardPanel["reading_job"]> & { already?: boolean };
type ActionMessage = Extract<Check, { kind: "stopped" }> | { kind: "refused" } | { kind: "policy"; problem: Problem; rechecked?: boolean };
type Edit = {
  text: string; revision: number; scope: string; conflict?: boolean; error?: string;
  reloading?: boolean; compare?: boolean;
};

type Identity = { scope: string; revision: number; jobId?: string };

function identity({ panel, port, binding }: Snapshot): Identity {
  const { harness, sid, resume_id, annotation_revision } = panel.session;
  return {
    scope: JSON.stringify([port, binding, harness, sid, resume_id]),
    revision: annotation_revision ?? 0,
    jobId: panel.reading_job?.id,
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
  const [generation, setGeneration] = useState(0);
  // Fence the old subscription immediately, even before React runs cleanup.
  const stream = useRef(0);
  const refresh = useCallback(() => setGeneration(++stream.current), []);
  const current = useRef<Identity | undefined>(undefined);
  const [event, setEvent] = useState<PanelEvent>();
  const [edit, setEdit] = useState<Edit>();
  const [override, setOverride] = useState<ActionMessage>();
  const [notice, setNotice] = useState<Extract<Check, { kind: "job" }>["notice"]>();
  const [job, setJob] = useState<Job>();
  const [pending, setPending] = useState(false);
  const busy = useRef<Identity | undefined>(undefined);
  const previous = useRef(status);
  useEffect(() => {
    const ended = previous.current === "running" && status === "idle";
    previous.current = status;
    if (!ended) return;
    const timer = setTimeout(refresh, 2000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  function receive(next: PanelEvent) {
    if (generation !== stream.current) return;
    const previous = current.current;
    const incoming = next.state === "panel" ? identity(next) : undefined;
    const same = incoming && previous && incoming.scope === previous.scope;
    if (same && incoming.revision < previous.revision) return;
    const revised = !same || previous.revision !== incoming.revision;
    const newJob = incoming?.jobId !== previous?.jobId;
    if (revised || newJob) {
      busy.current = undefined;
      setPending(false);
    }
    current.current = incoming;
    setEvent(next);
    const watched = next.state === "panel" && next.panel.reading_job;
    setJob(old => !revised && !newJob && old?.already && watched ? { ...watched, already: true } : undefined);
    if (revised || (newJob && incoming?.jobId)) setOverride(undefined);
    else if (next.state === "panel") setOverride(old => {
      if (old?.kind === "policy") {
        // One read may already have been in flight when the press was refused.
        if (old.rechecked || policyProblem(next.panel.reading_reason)) return undefined;
        return { ...old, rechecked: true };
      }
      if (next.stopped && old?.kind === "stopped" && old.action === "retry") return undefined;
      return old;
    });
    // A poll may change the phase or the next route, not the disclosure of
    // the check already in progress.
    const published = watched ? jobNotice(watched, next.panel.reading_route) : undefined;
    setNotice(old => revised || newJob ? published : old ?? published);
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
  async function once<T>(issued: Identity, run: () => Promise<T>, apply: (answer: T) => void) {
    if (busy.current || !matches(issued)) return;
    const token = { ...issued };
    busy.current = token;
    setPending(true);
    try {
      const answer = await run();
      if (busy.current === token) apply(answer);
    } catch {
      if (busy.current !== token) return;
      if (edit) setEdit({ ...edit, error: "Compass couldn't confirm the save." });
      else setOverride({ kind: "stopped", reason: "Compass couldn't confirm the action.", action: "Refresh" });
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
    const issued = { scope, revision, jobId: active?.id };
    const check = job ? running(job, job.already) : session.check;
    const changed = edit && edit.scope !== scope;
    const conflict = edit && (edit.conflict || edit.revision !== revision);
    const reload = () => {
      setEdit(edit && conflict && !changed ? { ...edit, reloading: true } : undefined);
      setOverride(undefined);
      setEvent(undefined);
      refresh();
    };
    function stopped(reason: string, action: "Refresh" | "Reload goal" | "retry" = "Refresh") {
      setOverride({ kind: "stopped", reason, action });
    }
    function follow(answer: PressResult) {
      if (answer.state === "running" || answer.state === "in-flight") {
        if (!answer.job) return stopped("Compass is busy with another check.");
        const next = { ...answer.job, notice: answer.state === "running" ? answer.notice ?? answer.job.notice : answer.job.notice };
        current.current = { scope, revision, jobId: next.id };
        setJob({ ...next, already: answer.state === "in-flight" });
        setNotice(jobNotice(next, panel.reading_route));
        setOverride(undefined);
        refresh();
      } else if (answer.state === "adoption-refused") {
        setOverride({ kind: "refused" });
      } else if (answer.state === "revision-changed") {
        stopped("The goal changed before the check started.", "Reload goal");
      } else if (answer.state === "failed" || answer.state === "cancelled") {
        stopped(answer.state === "cancelled" ? "Check cancelled." :
          refusals.get(answer.reason ?? "") ?? "Compass couldn't start the check.", "retry");
      } else {
        const policy = policyProblem(answer.state);
        if (policy) setOverride({ kind: "policy", problem: policy });
        else receive(answer);
      }
    }

    return {
      ...data, session: override?.kind === "refused" ? { ...session, goal: { kind: "refused" } } :
        override?.kind === "stopped" ? { ...session, check: override, step: undefined, lines: undefined } :
        { ...session, blocked, checksLeft: override?.kind === "policy" ? undefined : session.checksLeft,
          check: check.kind === "job" ? { ...check, notice } : check },
      edit: changed ? { text: "", changed } : edit && { ...edit, conflict, pending, awaiting: edit.conflict && edit.revision === revision },
      actions: {
        edit: () => setEdit({ text: "text" in session.goal ? session.goal.text : "", revision, scope }),
        change: text => {
          if (!busy.current) setEdit(old => old && { ...old, text, error: undefined });
        },
        discard: () => { if (!busy.current) setEdit(undefined); },
        refresh: reload,
        save: pending || !edit || changed || conflict ? undefined : () => once(issued,
          () => save({ ...bound, revision: edit.revision, goal: edit.text }), result => {
            if (result.state === "saved") {
              current.current = { scope, revision: result.revision, jobId: undefined };
              reload();
            } else if (result.state === "revision-changed" || result.state === "changed") {
              if (result.revision != null) current.current = { ...issued, revision: result.revision };
              setEdit({ ...edit, conflict: true });
              refresh();
            } else setEdit({ ...edit, error: "Compass couldn't save this goal." });
          }),
        check: pending || active || blocked ? undefined : () => once(issued,
          () => press({ ...bound, revision, ...(session.goal.kind === "draft" && { adopt: true }) }), follow),
        cancel: pending || !active || active.cancelling ? undefined : () => once(issued,
          () => cancel({ ...bound, job: active.id }), result => {
            if (result.state === "cancelling") {
              setJob({ ...active, cancelling: true });
              refresh();
            } else if (result.state === "not-running") stopped("The check already stopped.");
            else stopped("Compass couldn't cancel the check.");
          }),
      },
    };
  }

  const data = event?.state === "panel" ? project(event, target, title) :
    event && { title, provider, problem: problem(event.state) };
  return <>
    <Watch key={generation} target={target} receive={receive} retry={refresh} />
    {data ? <Panel theme={theme} compact={layout.compact}
      data={"session" in data && event?.state === "panel" ? reading(data, event) : data} /> :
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
