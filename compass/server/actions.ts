import { isDeepStrictEqual } from "node:util";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  cancelRpc, correction, correctionRpc, failure, job, keepRpc, notice, pressRpc, registerRpc,
  retryBlocked, revision, routeDestination, saveRpc, sessionBinding,
} from "../shared/compass";
import { object, Refusal } from "./board";
import { digest, resolveCancel, type resolvePanel, type Context } from "./session";

type Current = Awaited<ReturnType<typeof resolvePanel>>;
type Input = RpcInput<typeof pressRpc>;
const policy = (reason: unknown, retry_at: unknown) => {
  if (reason === "daily-cap" || reason === "model-calls-paused" ||
      reason === "store-unavailable" || reason === "run-disabled") {
    return failure.parse({ state: reason, retry_at: reason === "daily-cap" ? retry_at : undefined });
  }
};

export async function press(input: Input, { result, board, key }: Current): Promise<RpcOutput<typeof pressRpc>> {
  if (input.binding !== result.binding) throw new Refusal("changed");
  const { reading_route: route, draft, session } = result.panel;
  const blocked = policy(result.panel.reading_reason, result.panel.retry_at);
  if (blocked) return blocked;
  if (result.panel.goals_off || !result.panel.annotate || result.panel.annotate_unreadable || session.annotation_goal_unreadable ||
      !route?.disclosure?.trim() || !routeDestination(route) || (route.provider !== "claude" && route.provider !== "codex") ||
      (route.provider === "claude" && !route.model)) throw new Refusal("unavailable");
  if (session.reading_eligibility?.ok === false || retryBlocked(result.panel)) throw new Refusal("changed");
  if (input.adopt && !draft) throw new Refusal("adoption-refused");
  if (!input.adopt && !session.annotation_goal) throw new Refusal("failed");

  const { status, body } = await board.post("/api/reading", {
    ...key, press: true, observer_model: 1, expected_revision: input.revision, provider: route.provider,
    ...(route.consent_token !== undefined && { consent_token: route.consent_token }),
    ...(route.provider === "claude" && { model: route.model }),
    ...(input.adopt && draft && {
      adopt: draft.source, expected_prompt: draft.text, expected_prompt_at: draft.at,
      ...(draft.fact_id && { prompt_fact: draft.fact_id }),
    }),
  });
  const answer = object(body);
  const running = job.safeParse(answer.job);
  if (status === 202 && answer.ok === true && running.success) {
    return { state: "running", job: running.data, ...(answer.notice != null && { notice: notice.parse(answer.notice) }) };
  }
  const reason = answer.reason;
  const reading = object(answer.reading);
  const refusal = reading.reason == null ? policy(reason, answer.retry_at) : policy(reading.reason, reading.retry_at);
  if (refusal) return refusal;
  if (status === 409 && reason === "in-flight") return { state: "in-flight", ...(running.success && { job: running.data }) };
  if (status === 409 && reason === "revision-changed") throw new Refusal("revision-changed");
  if ((status === 400 && reason === "page-outdated") ||
      (status === 409 && reason === "send-settings-changed")) throw new Refusal("changed");
  if (reason === "provider-changed" || reason === "destination-changed") throw new Refusal("changed");
  if (status === 422) throw new Refusal("adoption-refused");
  if (reason === "no annotated session by that name") throw new Refusal("not-found");
  if (status === 403) throw new Refusal("forbidden");
  if (status === 400) throw new Refusal("invalid-request");
  const code = reason === "withheld" ? answer.withheld : reason;
  if (code === "cancelled" || code === "cancelled-unsent") throw new Refusal("cancelled");
  // Only eligibility codes from the board's press-time check are public.
  if (reason === "withheld" && (code === "turn-stop" || code === "idle-unknown" || code === "unobservable" ||
      code === "settling" || code === "stop-settling" || code === "revision-after-end")) {
    return { state: "failed", reason: code };
  }
  return { state: "failed" };
}

export async function cancel(input: RpcInput<typeof cancelRpc>, context: Context): Promise<RpcOutput<typeof cancelRpc>> {
  const { board, key } = await resolveCancel(input, context);
  const { status, body } = await board.post("/api/reading/cancel", {
    ...key, job: input.job, press: true, observer_model: 1,
  });
  const answer = object(body);
  if (status === 202 && answer.ok === true && answer.cancelling === true) return { state: "cancelling" };
  if (status === 409 && answer.reason === "not-running") {
    return { state: "not-running" };
  }
  throw new Refusal(status === 403 ? "forbidden" : "failed");
}

export async function keep(input: RpcInput<typeof keepRpc>, { board, result }: Current): Promise<RpcOutput<typeof keepRpc>> {
  if (input.goal !== result.panel.session.annotation_goal || !isDeepStrictEqual(input.review, result.panel.keep_goal)) {
    throw new Refusal("changed");
  }
  // Only the original five fields cross to Compass. Never replace the reader's
  // target with one obtained during the fresh read.
  const { status, body } = await board.post("/api/annotate", input.review.request);
  const answer = object(body);
  if (status === 200 && answer.ok === true && answer.outcome === "stored" && answer.persisted === true) {
    return { state: "kept" };
  }
  const { message } = object(answer.reason);
  return { state: "keep-refused", reason: typeof message === "string" && message.trim() ? message : undefined };
}

export async function save(input: RpcInput<typeof saveRpc>, { board, key, result }: Current): Promise<RpcOutput<typeof saveRpc>> {
  if (result.panel.reading_job) throw new Refusal("save-refused");
  const resumeId = key.harness === "claude" ? input.expected_resume_id : null;
  const nextStep = "Keep a copy of your goal outside Compass.";
  // A short session key can survive a transcript change between the watch and this read.
  if (key.harness === "claude" && (!resumeId || resumeId !== result.panel.session.resume_id)) {
    return { state: "save-refused", reason: nextStep };
  }
  const { status, body } = await board.post("/api/annotate", {
    ...key, goal: input.goal, expected_revision: input.revision,
    ...(resumeId && { expected_resume_id: resumeId }),
  });
  const answer = object(body);
  const saved = revision.safeParse(answer.saved_revision);
  if (status === 200 && answer.ok === true && answer.persisted === true && saved.success &&
      (answer.outcome === "stored" || answer.outcome === "unchanged")) {
    return { state: "saved", revision: saved.data };
  }
  const reason = object(answer.reason);
  if (status === 200 && answer.outcome === "refused" && reason.code === "unmatchable_session") {
    return { state: "save-refused", reason: typeof reason.message === "string" && reason.message.trim() ? reason.message : nextStep };
  }
  const discarded = status === 200 && answer.outcome === "refused" && answer.revision === null;
  const current = revision.safeParse(discarded ? 0 : answer.revision);
  if (current.success && current.data !== input.revision) return { state: "revision-changed", revision: current.data };
  throw new Refusal(status === 403 ? "forbidden" : "save-refused");
}

// A Codex receipt is board admission material scoped to a board instance and sid.
// It never crosses Paseo. Eviction or a reload requires composing again.
export function corrections() {
  const receipts = new Map<string, string>();
  const checkKey = ({ binding, revision, checked_at, evidence }: RpcInput<typeof registerRpc>) =>
    digest([sessionBinding(binding), revision, checked_at, evidence]);
  async function compose(input: RpcInput<typeof correctionRpc>, { board, key }: Current): Promise<RpcOutput<typeof correctionRpc>> {
    const scope = checkKey(input);
    const { status, body } = await board.post("/api/correction", {
      ...key, time_zone: input.time_zone, utc_offset_minutes: input.utc_offset_minutes,
    });
    // Another paired client can still register the previous preview while
    // this one is in flight. Invalidate it on reply, including a bad receipt.
    receipts.delete(scope);
    const answer = object(body);
    if (status === 403) throw new Refusal("forbidden");
    if (status === 200 && answer.ok === false && (answer.reason === "nothing" || answer.reason === "too-long")) {
      throw new Refusal(answer.reason);
    }
    const data = correction.safeParse(body);
    if (status !== 200 || answer.ok !== true || !data.success) throw new Refusal("correction-refused");
    if (key.harness === "codex") {
      const receipt = answer.copy_receipt;
      if (typeof receipt !== "string" || !/^[a-f0-9]{64}$/.test(receipt)) throw new Refusal("registration-refused");
      if (receipts.size >= 100) receipts.delete(receipts.keys().next().value!);
      receipts.set(scope, receipt);
    }
    return { state: "correction", ...data.data };
  }
  async function register(input: RpcInput<typeof registerRpc>, { board, key }: Current): Promise<RpcOutput<typeof registerRpc>> {
    const codex = key.harness === "codex";
    const receipt = codex ? receipts.get(checkKey(input)) : undefined;
    if (codex ? !receipt : !input.text?.trim()) throw new Refusal("registration-refused");
    const { status, body } = await board.post("/api/correction/copied", {
      ...key, ...(codex ? { receipt } : { text: input.text }),
    });
    const answer = object(body);
    if (status !== 200 || answer.ok !== true) throw new Refusal("registration-refused");
    // A refusal never carries unchanged; only a Claude copy still waiting does.
    const unchanged = key.harness === "claude" && answer.registered === false && answer.unchanged === true;
    if (answer.registered !== true && !unchanged) throw new Refusal("registration-refused");
    return { state: "registered" };
  }
  return { compose, register };
}
