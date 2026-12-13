import type { PanelEvent, Panel } from "../shared/compass";
import type { Check, Goal, Level, PanelData, Problem } from "./types";

export type Snapshot = Extract<PanelEvent, { state: "panel" }>;
export type Target = { workspaceId: string; agentId: string };
const levels = new Map<string, Level>([
  ["none_or_low", "On track"], ["medium", "Slightly off course"], ["high", "Off course"], ["extreme", "Way off course"],
]);
const reasons = new Map([
  ["later-direction", "A later direction of yours is unsettled."],
  ["line-not-shown-by-a-check", "A check has not shown that part of your goal is done."],
  ["goal-unclear", "The goal does not say what should be true when the work is done."],
  ["scan-incomplete", "The record was not read in full."],
  ["no-passing-check", "No check has passed yet."],
  ["check-not-recorded", "A check ran and its result was not recorded."],
  ["pass-older-than-read", "The last pass is older than the work it would show."],
  ["outcome-not-reached", "The agent hasn't reached this part of the goal yet."],
]);
const problems = new Map<string, [string, string]>([
  ["home-missing", ["Paseo can't find Compass home.", "Set PASEO_COMPASS_HOME to the Compass folder on the computer running Paseo's daemon."]],
  ["no-board", ["No Compass board answered.", "Start Compass on the computer running Paseo's daemon. Docker and boards on other computers aren't supported."]],
  ["update-compass", ["This version of Compass is too old for the plugin.", "Update Compass on the computer running Paseo."]],
  ["update-plugin", ["This board needs a newer plugin.", "Update the Compass plugin in Paseo."]],
  ["starting", ["The agent is starting.", "Compass will look for the session when the agent is ready."]],
  ["unsupported-provider", ["Compass can't check this kind of session yet.", "Open a Claude Code or Codex session."]],
  ["not-found", ["Compass has not found this session.", "Check that this session appears on the Compass board."]],
  ["ambiguous", ["Compass found more than one possible session.", "Check the session on the Compass board."]],
  ["retry", ["The session changed while Compass was reading it.", "Compass will try again shortly."]],
  ["goal", ["Saved goal unavailable", "Check that Compass can read its saved goals."]],
  ["model-calls-paused", ["AI use is paused.", "Resume AI use on the Compass board."]],
  ["daily-cap", ["You reached the daily limit for checks.", "Wait until tomorrow for another check."]],
  ["store-unavailable", ["Compass can't show the number of daily checks left.", "Check that Compass can read its saved settings."]],
  ["run-disabled", ["Checks are turned off for this run.", "Restart Compass with checks enabled."]],
  ["route", ["No check model is available.", "Check the model and sign-in on the Compass board."]],
]);

export function problem(state: string): Problem {
  const [reason, next] = problems.get(state) ?? ["Compass couldn't read this session.", "Check the Compass board. Paseo will try again shortly."];
  return { reason, next };
}

function time(seconds?: number | null) {
  if (seconds == null) return;
  const d = new Date(seconds * 1000);
  if (!Number.isFinite(d.getTime())) return;
  return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
}

function source(name?: string | null, draft = false) {
  const verb = draft ? "Drafted" : "Saved";
  switch (name) {
    case "typed": return "Edited by you";
    case "first-prompt": return verb + " from your first message";
    case "latest-prompt": return verb + " from your latest message";
    default: return verb + " from the session";
  }
}

function goal({ session: s, draft, goal_history }: Panel): Goal {
  if (!s.annotation_goal && !draft) return { kind: "none", bindingWhy: s.annotation_binding_why || undefined };
  const suggested = !s.annotation_goal && draft;
  return {
    kind: suggested ? "draft" : "saved", revision: s.annotation_revision ?? 0,
    text: suggested ? suggested.text : s.annotation_goal!,
    time: time(suggested ? suggested.at : s.annotation_goal_saved_at ?? s.annotation_at) ?? "Time unavailable",
    source: suggested ? (suggested.cut ? "Drafted from part of the session goal" : source(suggested.source, true)) :
      source(s.annotation_goal_source),
    historyUnavailable: goal_history === null,
    bindingWhy: s.annotation_binding_why || undefined,
    history: (goal_history ?? []).map(g => ({ text: g.goal, source: source(g.source), time: time(g.at) ?? "Time unavailable" })),
  };
}

function departures({ drift_view: drift, citations }: Panel) {
  const facts = new Map(citations.map(fact => [fact.fact_id, fact]));
  return (drift.lines ?? []).filter(line => line.key && drift.departures?.includes(line.key)).map(line => ({
    rule: line.clause || line.detail || "Your goal",
    detail: line.clause ? line.detail : undefined,
    quotes: (line.cites ?? []).flatMap(id => {
      const fact = facts.get(id);
      if (!fact?.summary) return [];
      const who = fact.type === "user_message" ? "You said" :
        fact.type === "agent_message" || fact.type === "assistant_message" ? "Agent said" :
          fact.subject === "write" ? "File write" : "Tool report";
      return [{ who, text: fact.summary, number: fact.number ?? null, at: time(fact.at) ?? "Time unavailable" }];
    }),
  }));
}

type Job = NonNullable<Panel["reading_job"]>;

export function jobNotice(job: Job, route: Panel["reading_route"]) {
  if (!job.notice) return;
  const { destination, provider = job.provider } = job.notice;
  const selected = route?.words_destination || route?.destination || route?.vendor;
  const vendor = destination === "api.anthropic.com" ? "Anthropic" : destination === "api.openai.com" ? "OpenAI" : destination;
  const matches = (value?: string) => value === destination || value === vendor;
  if (route?.disclosure && provider === route.provider && (!job.provider || job.provider === provider) &&
      destination && matches(selected) && (!route.destination || matches(route.destination))) return route.disclosure;
  return destination ? "This check sends data to " + destination + "." : undefined;
}

export function running(job: Job, already = false): Extract<Check, { kind: "job" }> {
  const phase = job.steps?.find(step => step.phase === job.phase)?.text || "Reading the session against your goal…";
  return { kind: "job", phase: job.cancelling ? "Cancelling…" : (already ? "A check is already running. " : "") + phase };
}

function answer({ panel: p, stopped }: Snapshot): Check {
  const { session: s, drift_view: d, reading_job: job } = p;
  if (job) return running(job);
  if (stopped === "cancelled") return { kind: "stopped", reason: "Check cancelled.", action: "retry" };
  const reason = stopped || d.latest_check_withheld || d.malformed || s.annotation_reading_refused || s.annotation_not_accurate
    ? s.annotation_reading_withheld || "Compass withheld the latest check." : undefined;
  const stale = d.stale?.kind;
  if (stale === "withdrawn" || stale === "intent" || stale === "work") return { kind: "stale", stale, reason };
  if (p.revision_read != null && p.revision_read !== s.annotation_revision) return { kind: "stale", stale: "intent", reason };
  if (reason) return { kind: "stopped", reason, action: "retry" };

  const codex = s.harness === "codex";
  const estimate = !codex && !d.reading && d.pill && d.pill.source !== "analysis";
  if (!d.reading && !estimate) {
    if (!codex && d.estimate?.level === "not_enough") {
      return { kind: "result", answer: "absence", word: "Too early to tell", estimate: true, why: "" };
    }
    return { kind: "unchecked" };
  }
  const level = !codex && d.pill && (estimate || (d.pill.source === "analysis" && !d.analysis?.withheld))
    ? levels.get(d.pill.level) : undefined;
  const checked = time(p.checked_at);
  const findings = departures(p);
  const why = [...(d.analysis?.reasons ?? []).map(key => reasons.get(key)),
    ...findings.map(line => line.detail)].filter(Boolean).join(" ");
  const result = {
    kind: "result" as const, why: why || (level === "On track" ? "No departure found in what Compass read." : ""),
    checkedAgo: checked && "at " + checked,
    entriesSince: p.entries_since ?? undefined, revisionRead: p.revision_read ?? undefined,
    capacity: p.prompt_size ? { promptKB: Math.ceil(p.prompt_size.prompt_bytes / 1024),
      maximumKB: Math.ceil(p.prompt_size.maximum_prompt_bytes / 1024) } : undefined,
  };
  // A pill is optional. The board publishes the finding and evidence separately.
  if (!level && !findings.length) {
    const vague = d.analysis?.reasons.includes("goal-unclear") ||
      d.lines?.some(line => line.key === "goal" && line.result === "goal too vague to analyze against");
    if (vague) return { ...result, answer: "absence", word: "Goal too vague to check" };
    if (d.analysis?.level === "not_enough" && d.analysis.reasons.includes("outcome-not-reached")) {
      return { ...result, answer: "absence", word: "Too early to tell" };
    }
    if (!codex || d.lines?.some(line => line.state === "cant-tell")) {
      return { ...result, answer: "absence", word: "Can't tell" };
    }
  }
  return { ...result, answer: "stored", level, departures: findings, estimate: !!estimate };
}

export function project(snapshot: Snapshot, target: Target, title: string): PanelData {
  const { panel: p, port } = snapshot;
  const { session: s, drift_view: d, reading_route: route, reading_reason: policy } = p;
  const follow = {
    title, provider: s.harness,
    state: s.ended_at != null || s.state === "ended" ? "Ended" : s.state === "needs_input" ? "Waiting on you" :
      s.state === "working" ? "Working" : s.state === "idle" ? "Quiet" : undefined,
  } as const;
  if (!p.annotate || p.annotate_unreadable || s.annotation_goal_unreadable || d.state === "unavailable") {
    return { ...follow, problem: problem("goal") };
  }
  const check = answer(snapshot);
  const blocked = policy && problems.has(policy) ? problem(policy) :
    !route?.disclosure || (route.provider !== "claude" && route.provider !== "codex") || (route.provider === "claude" && !route.model) ? problem("route") :
    s.reading_eligibility?.ok === false ? { reason: s.reading_eligibility.sentence || "Compass can't check yet.",
      next: "Wait for the agent to finish a turn." } : undefined;
  const superseded = p.revision_read != null && p.revision_read !== s.annotation_revision;
  const step = check.kind === "job" || superseded && !d.stale ? undefined : p.next_step ?? undefined;
  if (blocked && step?.control === "resume-ai") blocked.next = step.sentence;
  return { ...follow, session: {
    sid: s.sid, resumeId: s.resume_id ?? undefined, agentId: target.agentId, workspace: target.workspaceId,
    board: { port }, goal: goal(p), check, blocked, liveOn: d.live_on, step,
    lines: (d.lines ?? []).flatMap(line => {
      const next = line.key && line.state === "cant-tell" && p.line_steps[line.key];
      return next && !superseded && check.kind !== "job" && check.kind !== "stopped" &&
        !(check.kind === "stale" && (check.stale !== "work" || check.reason)) ?
        [{ clause: line.clause || "Goal", sentence: next.sentence }] : [];
    }),
    route: { model: route?.model || "Unavailable", signIn: route?.label || route?.provider || undefined,
      destination: route?.words_destination || route?.destination || route?.vendor || "", disclosure: route?.disclosure || "" },
    checksLeft: policy === "store-unavailable" || policy === "run-disabled" ? undefined : p.checks_left ?? undefined,
    numbered: d.entry_count ?? undefined, selected: p.selection?.selected_entries ?? undefined,
    runningFor: "Unavailable", files: { count: "Unavailable" },
  } };
}
