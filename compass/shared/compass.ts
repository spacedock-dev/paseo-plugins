import { defineRpc, defineSubscription, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

export const harness = z.enum(["claude", "codex"]);
export const sid = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
export const revision = z.int().nonnegative();
const id = z.string().min(1).max(256);
const who = z.strictObject({ agentId: id, workspaceId: id });
const binding = z.string().regex(/^[a-f0-9]{64}$/);
const bound = who.extend({ binding });

// The first half binds the press to what the reader saw. Only the second
// half identifies the session on this board across changes to check settings.
export function sessionBinding(binding: string) {
  return binding.slice(32);
}

// Parse the board at the daemon boundary. Zod objects ignore additions without
// forwarding arbitrary board fields, including in nested lists.
const text = z.string();
const number = z.number();
const flag = z.boolean();
const strings = z.array(text);
const count = revision.nullable();
const time = number.nullable();
const retryAt = number.positive().max(8.64e12).optional().catch(undefined);
export const notice = z.object({
  kind: text, provider: text, destination: text, content: number, tool_output: text, at: number,
}).partial();
export const job = z.object({
  id, phase: text, cancelling: flag, phase_at: number.optional(), started_at: number.optional(),
  provider: text.optional(), notice: notice.optional(), steps: z.array(z.object({ phase: text, text })).optional(),
  mode: text.optional(), blocked_reason: text.optional(),
  progress: z.object({
    version: number, stage: text,
    source: z.object({ streams_total: count, streams_verified: count, bytes_read: count, pages_read: count }),
    evidence: z.object({ planned: count, ended: number, current: count }),
    reconciliation: z.object({ ordinal: number, state: text }),
    accounting: z.object({
      state: text, totals: z.object({ calls: number, prompt_bytes: number, reply_bytes: number }).nullable(),
    }),
  }).nullish(),
});
const capacity = z.object({
  kind: text, policy: text, maximum_prompt_bytes: number, window_tokens: count, window_source: text,
  generation_reserve_tokens: number, cli_reserve_tokens: number, estimated_system_tokens: number,
  estimate_method: text, fit_verified: flag, policy_verified: flag, configuration_reason: text,
  reason: text, can_lower_prompt_setting: flag,
}).partial();
const route = z.object({
  label: text, vendor: text, reason: text, note: text, disclosure: text, disclosure_parts: strings,
  fallback: flag, destination: text, tool_output: text, words_destination: text, ci_read: text, consent_token: text,
  capacity, notice_due: flag, learned_context: z.object({ limit_tokens: number, learned_at: number }),
}).partial().extend({ harness, provider: text.nullable(), model: text.nullable() });
const line = z.object({
  key: text, state: text, result: text, why: text, lean: text, rests_on: text, limit: text,
  clause: text, detail: text, cites: strings, numbers: strings, unloaded: number, partial: flag,
}).partial();
const drift = z.object({
  state: text,
  annotate: flag, reading: flag, malformed: text, unsettled: flag, unsettled_count: number,
  drafted: flag, limited: flag, entry_count: count, window_count: count, lines: z.array(line),
  departures: strings, cited: strings, goal_messages_only: flag.optional().catch(undefined),
  priors: z.array(z.object({ key: text, read_at: time, answer: text, cites: strings,
    numbers: strings, clause: text, detail: text }).partial()),
  live_on: flag, revision: count, so_far: flag, latest_check_withheld: flag, failed_check: flag,
  analysis: z.object({ level: text, reasons: strings, withheld: flag }).nullable(),
  estimate: z.object({ level: text, source: text, save: flag,
    reasons: strings.optional().catch(undefined), source_line: text.optional().catch(undefined) }).partial().nullable(),
  pill: z.object({ level: text, source: text, so_far: flag.optional() }).nullable(),
  earlier_level: z.object({ level: text, read_at: number }).nullish().catch(undefined),
  stale: z.object({ kind: text, before: time }).nullable(),
}).partial().extend({ harness, sid });
const monitor = z.object({
  on: flag, episode: count, started_at: time, banner_due_at: time, deadline: time, confirm_by: time,
  visible: flag, last_end: z.object({ reason: text, at: number }).nullable(),
  level: z.object({ level: text, at: number, reasons: strings,
    floor_applied: flag.optional().catch(undefined), reason: text.optional().catch(undefined) }).partial().nullable(),
  label: text, destination: text.nullable(), notice_due: flag, disclosure: text.nullable(),
  model: text.nullable(), interval_sec: number, now: number,
}).partial();
const citation = z.object({
  fact_id: text, type: text, summary: text, number: text.nullable(), at: time,
  subject: text, result: text, entry_id: text, uuid: text.nullable(), line: count, ordinal: revision,
}).partial();

const words = text.refine(value => !!value.trim());
const keepGoal = z.strictObject({
  sentence: words,
  messages: z.array(z.strictObject({ fact_id: words, at: number.positive(), text: words })).min(1),
  request: z.strictObject({
    harness, sid, expected_revision: z.int().positive(), settle_through: number.positive(), paseo_keep: binding,
  }),
});

const step = z.object({ kind: text.optional().catch(undefined), sentence: text, control: text.nullable() });
export const panel = z.object({
  selection: z.object({ selected_entries: count }).nullish(),
  next_step: step.nullable(), line_steps: z.record(text, step),
  contract_version: z.literal(1),
  session: z.object({
    state_detail: text.nullable(), ended_at: time, annotation_binding_why: text.nullable(),
    annotation_goal_why: text.nullable(), annotation_goal_source: text.nullable(),
    annotation_goal_source_at: time, annotation_goal_saved_at: time, annotation_at: time,
    annotation_discarded_at: time, annotation_reading_refused: flag, annotation_not_accurate: flag,
    annotation_reading_withheld: text, annotation_reading_withheld_at: time,
    reading_eligibility: z.object({ ok: flag, reason: text.nullable(), until: time, sentence: text.nullable() }).nullable(),
  }).partial().extend({
    harness, sid, resume_id: sid.nullable(), state: text,
    annotation_goal: text.nullable(), annotation_revision: count, annotation_goal_unreadable: flag.nullable(),
    annotation_reading_withheld_reason: text.nullable(),
  }),
  // An incomplete optional offer must leave the ordinary board step usable.
  keep_goal: keepGoal.optional().catch(undefined),
  goal_messages_only: flag.optional().catch(undefined), explanation: words.optional().catch(undefined),
  no_departure_cited: flag.optional().catch(undefined),
  start_to_last_activity_seconds: count.catch(null).optional(),
  running_for_seconds: count.optional(), files_changed: count.optional(),
  annotate: flag, annotate_unreadable: text, goals_off: flag.optional().catch(undefined),
  goal_history: z.array(z.object({ goal: text, source: text, at: time, source_at: time })).nullable(),
  draft: z.object({ source: text, text, at: number, fact_id: text.optional(), cut: flag.optional() }).nullable(),
  citations: z.array(citation), drift_view: drift, checked_at: time, entries_since: count.optional(),
  revision_read: count, prompt_size: z.object({ prompt_bytes: number, maximum_prompt_bytes: number }).nullable(),
  reading_route: route.nullable(), reading_job: job.nullable(), checks_left: count,
  reading_reason: text.nullable(), retry_at: retryAt, live_monitor: monitor.nullable(),
});
export type Panel = z.infer<typeof panel>;

export function nonblank(value?: string) {
  return value?.trim() ? value : "";
}

// A vendor can serve several destinations. Use only the names bound to the press.
export function routeDestination(route: Panel["reading_route"]) {
  // Ignore formatting, controls, whitespace and blank glyphs when looking for a name.
  const visible = /[^\p{Cf}\p{Cc}\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]/u;
  return [route?.words_destination, route?.destination].find(name => name && visible.test(name)) ?? "";
}

// Technical details and the press must agree even when the board omits the label.
export function cliProvider(route: Panel["reading_route"]) {
  return route?.label || route?.provider || undefined;
}

// Check the whole review at display time and again before a write. Equal
// times are legitimate, so the last timestamp alone cannot identify the set.
export function keepReview({ keep_goal: offer, session: s, drift_view: d, annotate,
  goals_off, annotate_unreadable, reading_job }: Panel) {
  if (!offer || goals_off || !annotate || annotate_unreadable || reading_job || s.annotation_goal_unreadable !== false ||
      !s.annotation_goal?.trim() || d.state === "unavailable" || !d.unsettled) return;
  const { request, messages } = offer;
  if (request.harness !== s.harness || request.sid !== s.sid || request.expected_revision !== s.annotation_revision ||
      request.expected_revision !== d.revision || messages.length !== d.unsettled_count ||
      request.settle_through !== messages.at(-1)?.at) return;
  if (new Set(messages.map(m => m.fact_id)).size !== messages.length ||
      messages.some((m, i) => i > 0 && m.at < messages[i - 1].at)) return;
  return offer;
}

// A stored analysis may still describe a message the reader has since settled.
export function hasOpenMessages(d: Panel["drift_view"]) {
  return d.unsettled === true || (d.unsettled_count ?? 0) > 0;
}

// A wait with a check control asks for more work. A first-check refusal has no control.
export function firstCheckRefused({ drift_view: d, next_step: step }: Panel) {
  return !d.reading && !d.pill && (step?.kind === "restart-model-calls" ||
    step?.kind === "resume-ai" || (step?.kind === "wait" && !step.control));
}

export function retryBlocked(panel: Panel) {
  const { next_step, drift_view: d, session: s } = panel;
  if (hasOpenMessages(d) || firstCheckRefused(panel)) return true;
  // A second action beside Edit needs positive evidence.
  return next_step?.control === "goal-editor" && (s.reading_eligibility?.ok !== true ||
    !s.annotation_goal?.trim() || d.unsettled !== false || d.unsettled_count !== 0 ||
    d.analysis?.reasons.includes("later-direction") !== false);
}

// Check the same evidence on the panel and just before a Steer back write.
// Later entries alone do not invalidate a stored check.
export function staleReason({ drift_view, revision_read, session }: Panel) {
  const kind = drift_view.stale?.kind;
  if (kind === "withdrawn" || kind === "intent" || kind === "work") return kind;
  if (revision_read != null && revision_read !== session.annotation_revision) return "intent";
}

function usableReading({ session, drift_view: d }: Panel) {
  return d.reading && !d.malformed && !d.latest_check_withheld &&
    !session.annotation_reading_refused && !session.annotation_not_accurate;
}

// Only new work leaves the same goal and its saved evidence usable.
export function earlierCheck(panel: Panel) {
  const { session, revision_read, drift_view: d } = panel;
  return d.stale?.kind === "work" && (revision_read == null || revision_read === session.annotation_revision) &&
    usableReading(panel);
}

export function departureLines(drift: Panel["drift_view"]) {
  return (drift.lines ?? []).filter(line => line.key && drift.departures?.includes(line.key));
}

// Bind the raw matches and the cited entries behind the sentence and quotes.
// Unrelated entries and changes to provider disclosure do not replace a preview.
export function departureEvidence({ drift_view: drift, citations }: Panel) {
  const lines = departureLines(drift);
  const facts = new Map(citations.map(fact => [fact.fact_id, fact]));
  const cited = new Set(lines.flatMap(line => line.cites ?? []));
  const entries = Array.from(cited, id => {
    const fact = facts.get(id);
    return fact && [fact.entry_id, fact.type, fact.subject, fact.result, fact.at, fact.summary, fact.number];
  });
  return JSON.stringify([drift.departures, lines, entries]);
}

export function canSteer(panel: Panel) {
  if (!departureLines(panel.drift_view).length) return false;
  if (!staleReason(panel)) return usableReading(panel);
  return earlierCheck(panel) && !panel.drift_view.unsettled;
}

export const badge = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["not-found", "ambiguous", "unavailable"]) }),
  z.object({
    status: z.literal("ok"), checked: z.boolean(), checked_at: z.number().nullable(),
    level: z.string().nullable(), absence: z.string().nullable(), out_of_date: z.boolean(),
  }),
]);

export const failure = z.object({
  state: z.enum([
    "home-missing", "no-board", "update-compass", "update-plugin", "starting", "unsupported-provider",
    "not-found", "ambiguous", "invalid-request", "forbidden", "unavailable", "changed",
    "model-calls-paused", "daily-cap", "run-disabled", "store-unavailable", "revision-changed",
    "adoption-refused", "save-refused", "keep-refused", "failed", "cancelled", "retry",
    "nothing", "too-long", "out-of-date", "correction-refused", "registration-refused",
  ]),
  retry_at: retryAt, revision: revision.optional(), reason: z.string().optional(),
});
export type Failure = z.infer<typeof failure>;

const panelResult = z.union([failure, z.object({
  state: z.literal("panel"), panel, port: z.int().positive(), binding,
  stopped: z.enum(["failed", "cancelled"]).optional(),
})]);
export type PanelEvent = z.infer<typeof panelResult>;
export const panelRpc = defineRpc({ name: "panel", input: who, output: panelResult });
export const watch = defineSubscription({ name: "watch", input: who, event: panelResult });
export const badgesRpc = defineRpc({
  name: "badges", input: z.strictObject({}),
  output: z.union([failure, z.object({
    state: z.literal("badges"), checks: z.array(z.intersection(who.strip(), badge)),
  })]),
});
export const pressRpc = defineRpc({
  name: "press", input: bound.extend({ evidence: text, revision, adopt: z.boolean().optional() }),
  output: z.union([failure,
    z.object({ state: z.literal("running"), job, notice: notice.optional() }),
    z.object({ state: z.literal("in-flight"), job: job.optional() }),
  ]),
});
export type PressResult = RpcOutput<typeof pressRpc>;
export const cancelRpc = defineRpc({
  name: "cancel", input: bound.extend({ job: id }),
  output: z.union([failure, z.object({ state: z.literal("cancelling") }),
    z.object({ state: z.literal("not-running"), panel: panel.optional(), binding: binding.optional(), port: z.int().optional() }),
  ]),
});
export const keepRpc = defineRpc({
  name: "keep", input: bound.extend({ goal: words, review: keepGoal }),
  output: z.union([failure, z.object({ state: z.literal("kept") })]),
});
export const saveRpc = defineRpc({
  name: "save", input: bound.extend({ revision, expected_resume_id: sid.nullish(), goal: z.string().refine(s => Array.from(s).length <= 1000) }),
  output: z.union([failure, z.object({ state: z.literal("saved"), revision })]),
});
export const correction = z.object({
  parts: z.array(z.union([z.string(), z.object({ entry: z.string() })])).min(1),
  starter: z.string().optional(),
});
export const correctionLimit = 9700;
const displayed = bound.extend({ evidence: text, revision, checked_at: time });
export const correctionRpc = defineRpc({
  name: "correction", input: displayed.extend({
    time_zone: z.string().max(128), utc_offset_minutes: z.int().min(-960).max(960),
  }),
  output: z.union([failure, correction.extend({ state: z.literal("correction") })]),
});
export const registerRpc = defineRpc({
  name: "register", input: displayed.extend({
    text: z.string().min(1).refine(s => Array.from(s).length <= correctionLimit).optional(),
  }),
  output: z.union([failure, z.object({ state: z.literal("registered") })]),
});
