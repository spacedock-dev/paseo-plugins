import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const harness = z.enum(["claude", "codex"]);
export const sid = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
export const revision = z.int().nonnegative();
const id = z.string().min(1).max(256);
const who = z.strictObject({ agentId: id, workspaceId: id });
const binding = z.string().regex(/^[a-f0-9]{64}$/);
const bound = who.extend({ binding });
const record = z.looseObject({});
export const job = z.looseObject({ id, phase: z.string(), cancelling: z.boolean() });
export const notice = record;

// Keep v1 additions (including per-entry identity) at every level.
export const panel = z.looseObject({
  contract_version: z.literal(1),
  session: z.looseObject({
    harness, sid, resume_id: sid.nullable(), state: z.string(),
    annotation_goal: z.string().nullable(), annotation_revision: revision.nullable(),
    annotation_goal_unreadable: z.boolean().nullable(),
    annotation_reading_withheld_reason: z.string().nullable(),
  }),
  annotate: z.boolean(), annotate_unreadable: z.string(),
  goal_history: z.array(record).nullable(),
  draft: z.looseObject({
    source: z.string(), text: z.string(), at: z.number(), fact_id: z.string().optional(),
  }).nullable(),
  citations: z.array(record), drift_view: record, checked_at: z.number().nullable(),
  revision_read: revision.nullable(), prompt_size: record.nullable(),
  reading_route: z.looseObject({
    harness, provider: z.string().nullable(), model: z.string().nullable(),
  }).nullable(),
  reading_job: job.nullable(), checks_left: revision.nullable(), reading_reason: z.string().nullable(),
  live_monitor: record.nullable(),
});
export type Panel = z.infer<typeof panel>;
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
    "adoption-refused", "save-refused", "failed", "cancelled", "not-running",
    "nothing", "too-long", "correction-refused", "registration-refused",
  ]),
  revision: revision.optional(), reason: z.string().optional(),
});
export type Failure = z.infer<typeof failure>;

const panelResult = z.union([failure, z.object({
  state: z.literal("panel"), panel, port: z.int().positive(), binding,
  stopped: z.enum(["failed", "cancelled"]).optional(),
})]);
export const panelRpc = defineRpc({ name: "panel", input: who, output: panelResult });
export const watch = defineSubscription({ name: "watch", input: who, event: panelResult });
export const badgesRpc = defineRpc({
  name: "badges", input: z.strictObject({}),
  output: z.union([failure, z.object({
    state: z.literal("badges"), checks: z.array(z.intersection(who.strip(), badge)),
  })]),
});
export const pressRpc = defineRpc({
  name: "press", input: bound.extend({ revision, adopt: z.boolean().optional() }),
  output: z.union([failure,
    z.object({ state: z.literal("running"), job, notice: notice.optional() }),
    z.object({ state: z.literal("in-flight"), job: job.optional() }),
  ]),
});
export const cancelRpc = defineRpc({
  name: "cancel", input: bound.extend({ job: id }),
  output: z.union([failure, z.object({ state: z.literal("cancelling") })]),
});
export const saveRpc = defineRpc({
  name: "save", input: bound.extend({ revision, goal: z.string().refine(s => Array.from(s).length <= 1000) }),
  output: z.union([failure, z.object({ state: z.literal("saved"), revision })]),
});
export const correction = z.object({
  parts: z.array(z.union([z.string(), z.object({ entry: z.string() })])).min(1),
  starter: z.string().optional(),
});
export const correctionRpc = defineRpc({
  name: "correction", input: bound.extend({
    time_zone: z.string().max(128), utc_offset_minutes: z.int().min(-960).max(960),
  }),
  output: z.union([failure, correction.extend({ state: z.literal("correction") })]),
});
export const registerRpc = defineRpc({
  name: "register", input: bound.extend({
    text: z.string().min(1).refine(s => Array.from(s).length <= 9700).optional(),
  }),
  output: z.union([failure, z.object({ state: z.literal("registered") })]),
});
