import { useAgent, useRpc, useSubscription, useWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Text, View } from "react-native";
import { cancelRpc, pressRpc, saveRpc, watch, type Panel as BoardPanel, type PanelEvent, type PressResult } from "../shared/compass";
import { Panel } from "./Panel";
import { problem, project, running, type Target } from "./project";
import type { Check, Reading } from "./types";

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
type Edit = { text: string; revision: number; binding: string; conflict?: boolean; error?: string };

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
  const refresh = useCallback(() => setGeneration(n => n + 1), []);
  const [event, setEvent] = useState<PanelEvent>();
  const [edit, setEdit] = useState<Edit>();
  const [override, setOverride] = useState<Check>();
  const [job, setJob] = useState<BoardPanel["reading_job"]>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const previous = useRef(status);
  useEffect(() => {
    const ended = previous.current === "running" && status === "idle";
    previous.current = status;
    if (!ended) return;
    const timer = setTimeout(refresh, 2000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  function receive(next: PanelEvent) {
    setEvent(next);
    setJob(undefined);
    setOverride(undefined);
  }

  // A double tap can precede React disabling the button. Only reads retry.
  async function once<T>(run: () => Promise<T>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await run();
    } catch {
      if (edit) setEdit({ ...edit, error: "Compass couldn't confirm the save." });
      else setOverride({ kind: "stopped", reason: "Compass couldn't confirm the action.", action: "Refresh" });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function reading(data: Reading, current: Extract<PanelEvent, { state: "panel" }>): Reading {
    const { panel, binding } = current;
    const { session } = data;
    const bound = { ...target, binding };
    const revision = panel.session.annotation_revision ?? 0;
    const active = job ?? panel.reading_job;
    const conflict = edit && (edit.conflict || edit.revision !== revision || edit.binding !== binding);
    const reload = () => {
      setEdit(undefined);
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
        setJob(next);
        setOverride(running(next, session.route.disclosure, answer.state === "in-flight"));
        refresh();
      } else if (answer.state === "adoption-refused") {
        stopped("The draft changed. Compass didn't start a check.", "Reload goal");
      } else if (answer.state === "revision-changed") {
        stopped("The goal changed before the check started.", "Reload goal");
      } else if (answer.state === "failed" || answer.state === "cancelled") {
        stopped(answer.state === "cancelled" ? "Check cancelled." :
          refusals.get(answer.reason ?? "") ?? "Compass couldn't start the check.", "retry");
      } else {
        stopped(problem(answer.state).reason);
      }
    }

    return {
      ...data, session: { ...session, check: override ?? session.check },
      edit: edit && { ...edit, conflict, changed: edit.binding !== binding },
      actions: {
        edit: () => setEdit({ text: "text" in session.goal ? session.goal.text : "", revision, binding }),
        change: text => setEdit(old => old && { ...old, text, error: undefined }),
        discard: () => setEdit(undefined),
        refresh: reload,
        save: pending || !edit || conflict ? undefined : () => once(async () => {
          const result = await save({ ...bound, revision: edit.revision, goal: edit.text });
          if (result.state === "saved") reload();
          else if (result.state === "revision-changed" || result.state === "changed") {
            setEdit({ ...edit, conflict: true });
            refresh();
          } else setEdit({ ...edit, error: "Compass couldn't save this goal." });
        }),
        check: pending || active || session.blocked ? undefined : () => once(async () => {
          follow(await press({ ...bound, revision, ...(session.goal.kind === "draft" && { adopt: true }) }));
        }),
        cancel: pending || !active || active.cancelling ? undefined : () => once(async () => {
          const result = await cancel({ ...bound, job: active.id });
          if (result.state === "cancelling") {
            const next = { ...active, cancelling: true };
            setJob(next);
            setOverride(running(next, session.route.disclosure));
          } else if (result.state === "not-running") stopped("The check already stopped.");
          else stopped("Compass couldn't cancel the check.");
          refresh();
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
