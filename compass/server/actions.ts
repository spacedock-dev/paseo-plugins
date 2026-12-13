import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  cancelRpc, correction, correctionRpc, job, notice, pressRpc, registerRpc, revision, saveRpc,
} from "../shared/compass";
import { object, Refusal } from "./board";
import { digest, resolveCancel, type resolvePanel, type Context } from "./session";

type Current = Awaited<ReturnType<typeof resolvePanel>>;
type Input = RpcInput<typeof pressRpc>;
const policy = (reason: unknown) => {
  if (reason === "daily-cap" || reason === "model-calls-paused" ||
      reason === "store-unavailable" || reason === "run-disabled") throw new Refusal(reason);
};

export async function press(input: Input, { result, board, key }: Current): Promise<RpcOutput<typeof pressRpc>> {
  const { reading_route: route, draft, session } = result.panel;
  policy(result.panel.reading_reason);
  if (!result.panel.annotate || result.panel.annotate_unreadable || session.annotation_goal_unreadable ||
      !route || (route.provider !== "claude" && route.provider !== "codex") ||
      (route.provider === "claude" && !route.model)) throw new Refusal("unavailable");
  if (input.adopt && !draft) throw new Refusal("adoption-refused");
  if (!input.adopt && !session.annotation_goal) throw new Refusal("failed");

  const { status, body } = await board.post("/api/reading", {
    ...key, press: true, observer_model: 1, expected_revision: input.revision, provider: route.provider,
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
  policy(object(answer.reading).reason ?? reason);
  if (status === 409 && reason === "in-flight") return { state: "in-flight", ...(running.success && { job: running.data }) };
  if (status === 409 && reason === "revision-changed") throw new Refusal("revision-changed");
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

export async function save(input: RpcInput<typeof saveRpc>, { board, key }: Current): Promise<RpcOutput<typeof saveRpc>> {
  const { status, body } = await board.post("/api/annotate", {
    ...key, goal: input.goal, expected_revision: input.revision,
  });
  const answer = object(body);
  const saved = revision.safeParse(answer.saved_revision);
  if (status === 200 && answer.ok === true && answer.persisted === true && saved.success &&
      (answer.outcome === "stored" || answer.outcome === "unchanged")) {
    return { state: "saved", revision: saved.data };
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
  const confirmed = new Set<string>();
  const checkKey = ({ binding, revision, checked_at }: RpcInput<typeof registerRpc>) =>
    JSON.stringify([binding, revision, checked_at]);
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
    const scope = checkKey(input);
    const receipt = receipts.get(scope);
    if (codex ? !receipt : !input.text?.trim()) throw new Refusal("registration-refused");
    const { status, body } = await board.post("/api/correction/copied", {
      ...key, ...(codex ? { receipt } : { text: input.text }),
    });
    const answer = object(body);
    if (status !== 200 || answer.ok !== true) throw new Refusal("registration-refused");
    // Claude reports both unchanged and refused as registered: false. Only
    // trust a repeat of the exact words already confirmed for this check.
    const copy = !codex && digest([scope, input.text]);
    const unchanged = answer.registered === false && copy && confirmed.has(copy);
    if (answer.registered !== true && !unchanged) throw new Refusal("registration-refused");
    if (copy) {
      confirmed.delete(copy);
      confirmed.add(copy);
      if (confirmed.size > 100) confirmed.delete(confirmed.values().next().value!);
    }
    return { state: "registered" };
  }
  return { compose, register };
}
