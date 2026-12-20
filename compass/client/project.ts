import {
  cliProvider, departureLines, earlierCheck, firstCheckRefused, hasOpenMessages, keepReview, nonblank,
  retryBlocked, routeDestination, staleReason, type PanelEvent, type Panel,
} from "../shared/compass";
import { boardStep, eligibilityStep, policyProblem, problem, time } from "./problems";
import { departureSentence } from "./departureSentence";
import { reasonText } from "./reasons";
import type { Check, Goal, Level, PanelData } from "./types";

export type Snapshot = Extract<PanelEvent, { state: "panel" }>;
export type Target = { workspaceId: string; agentId: string };
const levels = new Map<string, Level>([
  ["none_or_low", "On track"], ["medium", "Slightly off course"], ["high", "Off course"], ["extreme", "Way off course"],
]);

function earlierLevel({ earlier_level: earlier }: Panel["drift_view"]) {
  if (!earlier) return;
  const level = levels.get(earlier.level);
  const clock = time(earlier.read_at);
  if (!level || !clock) return;
  const date = new Date(earlier.read_at * 1000);
  const day = date.toDateString() === new Date().toDateString() ? "" :
    [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-") + " ";
  return `Earlier level: ${level} · read ${day}${clock}`;
}

function leanSummary({ lines, failed_check, analysis }: Panel["drift_view"]) {
  if (failed_check || analysis?.withheld || analysis?.reasons.includes("record-changed")) return;
  const rows = lines?.filter(row => row.key !== "claims");
  const lean = rows?.[0]?.lean;
  if (!rows?.every(row => row.state === "cant-tell" && row.lean === lean)) return;
  if (lean === "consistent") return "Leaning: in line with your goal · low confidence";
  if (lean === "departure") return "Leaning: away from your goal · low confidence";
}

function duration(seconds?: number | null) {
  if (seconds == null) return "Unavailable";
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function source(name?: string | null, draft = false, part = false) {
  const from = (draft ? "Drafted" : "Saved") + (part ? " from part of " : " from ");
  switch (name) {
    case "typed": return "Edited by you";
    case "first-prompt": return from + "your first message";
    case "latest-prompt": return from + "your latest message";
    case "session-goal": return from + (part ? "the session goal" : "the session");
    default: return from + "the session";
  }
}

function goal({ session: s, draft, goal_history }: Panel): Goal {
  if (!s.annotation_goal && !draft) return { kind: "none", bindingWhy: s.annotation_binding_why || undefined };
  const suggested = !s.annotation_goal && draft;
  return {
    kind: suggested ? "draft" : "saved", revision: s.annotation_revision ?? 0,
    text: suggested ? suggested.text : s.annotation_goal!,
    time: time(suggested ? suggested.at : s.annotation_goal_saved_at ?? s.annotation_at) ?? "Time unavailable",
    source: suggested ? source(suggested.source, true, suggested.cut === true) :
      source(s.annotation_goal_source),
    historyUnavailable: goal_history === null,
    bindingWhy: s.annotation_binding_why || undefined,
    history: (goal_history ?? []).map(g => ({ text: g.goal, source: source(g.source), time: time(g.at) ?? "Time unavailable" })),
  };
}

function departures({ drift_view: drift, citations }: Panel) {
  const facts = new Map(citations.map(fact => [fact.fact_id, fact]));
  return departureLines(drift).map(line => ({
    rule: line.clause || line.detail || "Your goal",
    detail: line.clause ? line.detail : undefined,
    quotes: (line.cites ?? []).flatMap(id => {
      const fact = facts.get(id);
      if (!fact?.summary) return [];
      const who = fact.type === "user_message" ? "You said" :
        fact.type === "agent_message" || fact.type === "assistant_message" ? "Agent said" :
          fact.subject === "write" ? "File write" : "Tool report";
      const clock = fact.at != null && fact.at > 0 ? time(fact.at) : undefined;
      return [{ who, text: fact.summary, number: fact.number ?? null, at: clock ?? "Time unavailable" }];
    }),
  }));
}

type Job = NonNullable<Panel["reading_job"]>;

export function jobNotice(job: Job, route: Panel["reading_route"]) {
  if (!job.notice) return;
  const { destination, provider = job.provider } = job.notice;
  const vendor = destination === "api.anthropic.com" ? "Anthropic" : destination === "api.openai.com" ? "OpenAI" : destination;
  const matches = (value?: string) => value === destination || value === vendor;
  if (route?.disclosure?.trim() && provider === route.provider && (!job.provider || job.provider === provider) &&
      destination && matches(routeDestination(route)) && (!route.destination?.trim() || matches(route.destination))) {
    return route.disclosure;
  }
  return destination ? "This check sends data to " + destination + "." : undefined;
}

export function running(job: Job, already = false): Extract<Check, { kind: "job" }> {
  const phase = job.steps?.find(step => step.phase === job.phase)?.text || "Reading the session against your goal…";
  return { kind: "job", phase: job.cancelling ? "Cancelling…" : (already ? "A check is already running. " : "") + phase };
}

function estimateLabel(source?: string) {
  return source === "monitor" ? "Live monitor" : "Live estimate";
}

function sessionAdvice(kind?: string) {
  return kind === "continue-session" || kind === "answer-session" || kind === "review-result";
}

const numberedLine = /^line_[1-9]\d*$/;

function hasOutcomeLine(d: Panel["drift_view"]) {
  return d.lines?.some(({ key }) => key === "output" || numberedLine.test(key ?? ""));
}

// DriftLevelView.tsx absence() selects one summary. drift/level.ts retains independent reasons.
const summaryTokens = new Set([
  "record-changed", "later-direction", "goal-unclear", "outcome-not-reached", "line-not-shown-by-a-check",
]);

const insufficientEvidence = "The record did not give Compass enough evidence to place the work on the scale.";

function readingReason({ drift_view: d, next_step, line_steps }: Panel, vague: boolean) {
  const reasons = d.analysis?.level === "not_enough" ? d.analysis.reasons : [];
  for (const token of ["record-changed", "later-direction"]) {
    if (reasons.includes(token)) return reasonText(token);
  }
  if (vague) return "Give the goal a specific outcome Compass can check.";
  if (reasons.includes("outcome-not-reached")) {
    // Without a step kind only the blocker in drift/sentences.ts BLOCKER_LINES is known.
    if (!next_step?.kind) return reasonText("outcome-not-reached");
    return sessionAdvice(next_step?.kind) && reasons.length === 1 && !d.failed_check
      ? "The last check didn’t reach your goal."
      : "The record has too little work to check progress yet.";
  }
  // Paseo publishes the excerpt step instead of raw coverage.
  if (next_step?.kind === "edit-goal" && next_step.sentence.endsWith("The saved goal is only an excerpt of the first prompt.")) {
    return insufficientEvidence;
  }
  if (reasons.includes("line-not-shown-by-a-check")) {
    const goalOnly = d.lines && !hasOutcomeLine(d) && !Object.keys(line_steps).some(key => numberedLine.test(key));
    return reasons.length === 1 && goalOnly && !d.failed_check && next_step?.kind !== "edit-goal"
      ? "Compass could not verify a recorded result for your goal."
      : insufficientEvidence;
  }
}

function answer({ panel: p, stopped }: Snapshot): Check {
  const { session: s, drift_view: d, reading_job: job } = p;
  if (job) return running(job);
  if (stopped === "cancelled") return { kind: "stopped", reason: "Check cancelled.", action: "retry" };
  const stale = staleReason(p);
  const detail = s.annotation_reading_withheld;
  const withheldSummary = "The latest progress check did not produce a reading.";
  let reason;
  if (d.latest_check_withheld) {
    reason = detail || withheldSummary;
    if (!stale && detail && !detail.includes(withheldSummary)) reason = withheldSummary + " " + detail;
  } else if (stopped || d.malformed || s.annotation_reading_refused || s.annotation_not_accurate) {
    reason = detail || "Compass withheld the latest check.";
  }
  const checked = time(p.checked_at);
  const checkedAgo = checked && "at " + checked;
  const codex = s.harness === "codex";
  if (stale) {
    const earlier = !reason && earlierCheck(p);
    return { kind: "stale", stale, checkedAgo, reason,
      earlierLevel: earlier && !codex ? earlierLevel(d) : undefined,
      departures: earlier ? departures(p) : undefined };
  }
  if (reason) return { kind: "stopped", reason, action: "retry" };

  const soFar = d.so_far || d.pill?.so_far;
  const estimate = !codex && !d.reading && d.pill && d.pill.source !== "analysis";
  const sourceLine = d.estimate?.source === "live" ? nonblank(d.estimate.source_line) : undefined;
  if (!d.reading && !estimate) {
    if (p.next_step?.kind === "check-progress" || firstCheckRefused(p)) return { kind: "unchecked" };
    if (!codex && d.estimate?.level === "not_enough") {
      return { kind: "result", answer: "absence", word: "Too early to tell",
        estimate: estimateLabel(d.estimate.source), sourceLine, soFar, why: "" };
    }
    return { kind: "unchecked" };
  }
  const level = !codex && d.pill && (estimate || (d.pill.source === "analysis" && !d.analysis?.withheld))
    ? levels.get(d.pill.level) : undefined;
  const findings = departures(p);
  const summary = d.reading ? departureSentence(p, d.so_far) : undefined;
  const tokens = estimate ? d.estimate?.reasons :
    d.analysis?.reasons.filter(token => !summary || token !== "departure");
  const verdict = p.live_monitor?.level;
  const monitor = estimate && d.pill?.source === "monitor" && !tokens?.length && !verdict?.floor_applied
    ? verdict?.reason : undefined;
  const vague = d.analysis?.reasons.includes("goal-unclear") ||
    !!d.lines?.some(line => line.key === "goal" && line.result === "goal too vague to analyze against");
  const explanation = !level && d.reading ? readingReason(p, vague) : undefined;
  const sentences = explanation
    ? [explanation, ...new Set(tokens?.filter(token => !summaryTokens.has(token)).map(reasonText))]
    : (tokens ?? []).map(token =>
      token === "line-not-shown-by-a-check" && d.reading && !hasOutcomeLine(d)
        ? "Your goal is not shown by any check." : reasonText(token));
  const why = [monitor, summary, ...sentences, ...findings.map(line => line.detail)].filter(Boolean).join(" ");
  const result = {
    kind: "result" as const, soFar,
    sourceLine: estimate && d.pill?.source === "live" ? sourceLine : undefined,
    why: why || (level === "On track" ? "No departure found in what Compass read." :
      level ? "Compass did not provide a reason for this level." : ""),
    checkedAgo,
    entriesSince: p.entries_since ?? undefined, revisionRead: p.revision_read ?? undefined,
    capacity: p.prompt_size ? { promptKB: Math.ceil(p.prompt_size.prompt_bytes / 1024),
      maximumKB: Math.ceil(p.prompt_size.maximum_prompt_bytes / 1024) } : undefined,
  };
  // A pill is optional. The board publishes the finding and evidence separately.
  if (!level && !findings.length) {
    if (codex && summary) {
      return { ...result, answer: "stored", departures: findings, evidenceUnavailable: true,
        retryBlocked: retryBlocked(p) };
    }
    if (p.goal_messages_only || d.goal_messages_only) {
      return { ...result, answer: "absence", word: "Can't tell", retryBesideEdit: !retryBlocked(p),
        why: p.explanation || "Compass’s reader thought your goal looked done. It cited only the agent’s messages, so Compass couldn’t verify the result." };
    }
    if (vague) return { ...result, soFar: false, answer: "absence", word: "Goal too vague to check" };
    if (!sessionAdvice(p.next_step?.kind) && d.analysis?.level === "not_enough" &&
        !d.analysis.reasons.includes("later-direction") && d.analysis.reasons.includes("outcome-not-reached")) {
      return { ...result, answer: "absence", word: "Too early to tell" };
    }
    if (!codex || d.lines?.some(line => line.state === "cant-tell")) {
      const uncited = p.no_departure_cited === true && !codex && d.failed_check === false && d.analysis?.withheld === true;
      return { ...result, answer: "absence", word: "Can't tell", lean: leanSummary(d),
        why: uncited ? ["The check cited no departure.", why].filter(Boolean).join(" ") : why,
        retryBesideEdit: !retryBlocked(p) };
    }
  }
  return { ...result, answer: "stored", level, departures: findings,
    estimate: estimate ? estimateLabel(d.pill?.source) : undefined };
}

function eligibilityAdvice(reason?: string | null) {
  const next = eligibilityStep(reason);
  return next ? { next } : { next: "Check the session on the Compass board.", destination: "board" as const };
}

// Older boards can publish the restart without a kind or through eligibility alone.
const restart = "Restart without --no-observer-model or its alias --no-harness-usage to allow a reading.";
const restartAdvice = ["Model calls are off for this run. " + restart, restart];

export function project(snapshot: Snapshot, target: Target, title: string): PanelData {
  const { panel: p, port } = snapshot;
  const { session: s, drift_view: d, reading_route: route, reading_reason: policy } = p;
  const ended = s.ended_at != null || s.state === "ended";
  const follow = {
    title, provider: s.harness,
    state: ended ? "Ended" : s.state === "needs_input" ? "Waiting on you" :
      s.state === "working" && s.state_detail === "waiting on a linked child session" ? "Quiet · Helper working" :
      s.state === "working" ? "Working" : s.state === "idle" ? "Quiet" : undefined,
  } as const;
  if (p.goals_off) return { ...follow, problem: problem("goals-off") };
  if (p.annotate_unreadable.trim()) return { ...follow, problem: { reason: p.annotate_unreadable, next: "" } };
  if (!p.annotate || p.annotate_unreadable || s.annotation_goal_unreadable || d.state === "unavailable") {
    return { ...follow, problem: problem("goal") };
  }
  const check = answer(snapshot);
  const disclosure = nonblank(route?.disclosure);
  const destination = routeDestination(route);
  const superseded = p.revision_read != null && p.revision_read !== s.annotation_revision;
  const step = p.next_step && check.kind !== "job" && !(superseded && !d.stale) ? boardStep(p.next_step) : undefined;
  // A first check can be refused alongside an independent monitor level.
  const wait = !d.reading && step?.kind === "wait" && !step.control ? nonblank(step.sentence) : "";
  const eligibility = s.reading_eligibility;
  const held = eligibility?.ok === false ? nonblank(eligibility.sentence ?? "") : "";
  // A provider-less first check publishes the CLI requirement without a step kind.
  const noReader = !d.reading && route?.provider === null && step && !step.kind && !step.control
    ? nonblank(step.sentence) : "";
  const guidance = noReader ? { reason: noReader, next: "" } : policyProblem(policy, p.retry_at);
  const specific = wait || held;
  if (!noReader && guidance && specific) {
    if (policy === "store-unavailable") {
      const restore = "Restore access to the Compass store before checking progress.";
      guidance.reason = specific;
      guidance.next = specific.includes(restore) ? "" : restore;
    } else if (policy === "daily-cap") {
      guidance.reason = specific === "Daily check limit reached." ? specific : specific + " " + guidance.reason;
    } else {
      guidance.reason += " " + specific;
    }
  }
  const blocked = guidance ?? (
    !s.annotation_goal && !p.draft ? undefined :
    !route || !disclosure || (route.provider !== "claude" && route.provider !== "codex") || (route.provider === "claude" && !route.model) ? problem("route") :
    eligibility?.ok === false ? { reason: specific || "Compass can't check yet.",
      ...(wait && eligibility.reason === null && held === wait ? { next: "" } : eligibilityAdvice(eligibility.reason)) } : undefined);
  if (blocked && policy === "run-disabled") {
    const typed = step?.kind === "restart-model-calls" && nonblank(step.sentence);
    const legacy = restartAdvice.find(advice => step?.sentence.trim() === advice || held.trim() === advice);
    blocked.next = typed || legacy || blocked.next;
  }
  if (blocked && policy === "model-calls-paused" && check.kind === "unchecked" && step?.kind === "resume-ai") {
    blocked.next = step.sentence;
  }
  if (blocked && policy === "model-calls-paused" && step && (step.control === "resume-ai" || check.kind === "stopped")) {
    if (step.control !== "goal-editor" && step.control !== "check-progress") {
      blocked.next = step.sentence;
      blocked.destination = step.destination;
    }
  }
  return { ...follow, session: {
    sid: s.sid, resumeId: s.resume_id ?? undefined, agentId: target.agentId, workspace: target.workspaceId,
    board: { port }, goal: goal(p), check, blocked, unsettled: hasOpenMessages(d), step,
    // An unnamed recipient prevents a new check, not goal edits, review or Steer back.
    destinationSetup: !blocked && !destination && (s.annotation_goal || p.draft) ? problem("destination") : undefined,
    keep: keepReview(p),
    lines: (d.lines ?? []).flatMap(line => {
      const next = line.key && line.state === "cant-tell" && p.line_steps[line.key];
      return next && !superseded && check.kind !== "job" && check.kind !== "stopped" &&
        !(check.kind === "stale" && (check.stale !== "work" || check.reason)) ?
        [{ clause: line.clause || "Goal", sentence: next.sentence, destination: boardStep(next).destination }] : [];
    }),
    route: { model: route?.model || "Unavailable", cliProvider: cliProvider(route), destination, disclosure },
    checksLeft: policy === "store-unavailable" || policy === "run-disabled" ? undefined : p.checks_left ?? undefined,
    numbered: d.entry_count ?? undefined, selected: p.selection?.selected_entries ?? undefined,
    startToLastActivity: p.running_for_seconds == null && !ended && p.start_to_last_activity_seconds != null
      ? duration(p.start_to_last_activity_seconds) : undefined,
    runningFor: duration(p.running_for_seconds), files: { count: p.files_changed ?? "Unavailable" },
  } };
}
