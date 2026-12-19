import { nodeSignal, PeerChanged, type Peer } from "./request";
import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { badge, badgesRpc, cliProvider, harness, keepReview, panel, panelRpc, sessionBinding, sid, type Failure } from "../shared/compass";
import { active, discover, object, Refusal, required } from "./board";

type Who = RpcInput<typeof panelRpc>;
type Agent = {
  id: string; workspaceId?: string; provider: string;
  status?: string; archivedAt?: string | null;
  runtimeInfo?: { provider?: string; sessionId?: string | null };
};
export type Context = PluginHandlerContext & { signal: AbortSignal; peer?: Peer };

export async function respond<T>(run: (signal: AbortSignal) => Promise<T>, stop: AbortSignal): Promise<T | Failure> {
  // Leave time for Paseo to deliver the answer inside its 30-second RPC limit.
  const signal = nodeSignal.any([stop, nodeSignal.timeout(25000)]);
  // Paseo refresh/list and filesystem metadata calls do not take a signal.
  // Settle the RPC now and also fence late continuations at every boundary.
  let onAbort: () => void;
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Refusal("unavailable"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    active(signal);
    const answer = await Promise.race([run(signal), deadline]);
    active(signal);
    return answer;
  } catch (error) {
    if (error instanceof PeerChanged) return { state: "changed" };
    return { state: error instanceof Refusal ? error.state : "unavailable" };
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

function identity(agent: Agent) {
  if (agent.archivedAt != null) throw new Refusal("not-found");
  if (agent.runtimeInfo?.provider !== undefined && agent.runtimeInfo.provider !== agent.provider) {
    throw new Refusal("changed");
  }
  const provider = harness.safeParse(agent.provider);
  if (!provider.success) throw new Refusal("unsupported-provider");
  const session = agent.runtimeInfo?.sessionId;
  if (!session) {
    if (agent.status === "closed" || agent.status === "error") throw new Refusal("not-found");
    throw new Refusal("starting");
  }
  if (!sid.safeParse(session).success) throw new Refusal("invalid-request");
  return { harness: provider.data, sid: session };
}

async function lookup(who: Who, { paseo, signal }: Context) {
  active(signal);
  const snapshot = await paseo.agents.ref(who.agentId).refresh();
  active(signal);
  const agent = snapshot?.agent;
  if (!agent || agent.id !== who.agentId || agent.workspaceId !== who.workspaceId) throw new Refusal("not-found");
  return identity(agent);
}

type Pair = ReturnType<typeof identity>;
type Board = Awaited<ReturnType<typeof discover>>;

export function digest(values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}

// Cancel can verify the same identity without reading the transcript.
function sessionDigest(board: Board, who: Who, pair: Pair, key: string) {
  return digest([board.instance, who.workspaceId, who.agentId, pair, key]);
}

async function recheck(who: Who, pair: Pair, context: Context) {
  const latest = await lookup(who, context);
  if (latest.sid !== pair.sid || latest.harness !== pair.harness) throw new Refusal("changed");
}

export async function resolvePanel(who: Who, context: Context) {
  const { signal } = context;
  const pair = await lookup(who, context);
  const board = await discover(signal, context.peer);
  const body = await board.get("/api/paseo/session?" + new URLSearchParams(pair));
  active(signal);
  const data = required(panel, body);
  if (!keepReview(data)) delete data.keep_goal;
  const { session, reading_route: route, draft } = data;
  const native = pair.sid.toLowerCase();
  const key = session.sid.toLowerCase();
  if (data.drift_view.harness !== session.harness || data.drift_view.sid.toLowerCase() !== key ||
    pair.harness !== session.harness || (route && route.harness !== pair.harness) ||
    (key !== native && !(pair.harness === "claude" && key.length === 8 && native.startsWith(key) && session.resume_id?.toLowerCase() === native)) ||
    (pair.harness === "codex" && native.length >= 64)) throw new Refusal("ambiguous");

  // A focused board read can take seconds. Recheck the daemon mapping before
  // publishing the answer or using its short key for a write.
  await recheck(who, pair, context);
  // Bind what the reader agreed to, independent of whether the notice is still due.
  const pressDigest = digest([
    route?.provider, cliProvider(route), route?.model, route?.destination, route?.words_destination,
    route?.consent_token, route?.ci_read, route?.tool_output, route?.disclosure, route?.disclosure_parts, draft,
  ]);
  const binding = pressDigest + sessionDigest(board, who, pair, session.sid);
  const reason = session.annotation_reading_withheld_reason;
  const stopped: "cancelled" | "failed" = reason?.startsWith("cancelled") ? "cancelled" : "failed";
  const result = {
    state: "panel" as const, panel: data, port: board.port, binding,
    ...(!data.reading_job && reason && data.drift_view.latest_check_withheld === true && { stopped }),
  } satisfies RpcOutput<typeof panelRpc>;
  return { result, board, key: { harness: session.harness, sid: session.sid } };
}

// A stored ok reply is the board's uniqueness decision for the echoed full
// pair. Never infer a match from a prefix without that decision.
function checkedKey(session: string, item: unknown) {
  const row = object(item);
  if (row.session !== session) throw new Refusal("unavailable");
  if (row.status !== "ok") return;
  const key = sid.safeParse(row.sid);
  if (!key.success) throw new Refusal("ambiguous");
  const [provider, native] = session.toLowerCase().split(":");
  const lower = key.data.toLowerCase();
  if ((provider === "codex" && native.length >= 64) ||
      (lower !== native && !(provider === "claude" && lower.length === 8 && native.startsWith(lower)))) {
    throw new Refusal("ambiguous");
  }
  return key.data;
}

export async function resolveCancel(input: Who & { binding: string }, context: Context) {
  const pair = await lookup(input, context);
  const board = await discover(context.signal, context.peer);
  const session = pair.harness + ":" + pair.sid;
  const { checks } = await board.get("/api/paseo/checks?session=" + session);
  if (!Array.isArray(checks) || checks.length !== 1) throw new Refusal("unavailable");
  const key = checkedKey(session, checks[0]);
  const { status } = required(badge, checks[0]);
  if (status !== "ok") throw new Refusal(status);
  if (!key || sessionBinding(input.binding) !== sessionDigest(board, input, pair, key)) {
    throw new Refusal("changed");
  }
  await recheck(input, pair, context);
  return { board, key: { harness: pair.harness, sid: key } };
}

export async function badges({ paseo, signal }: Context): Promise<RpcOutput<typeof badgesRpc>> {
  const pairs: (Who & { session: string })[] = [];
  let cursor: string | undefined;
  do {
    if (signal.aborted) throw new Refusal("unavailable");
    const page = await paseo.agents.list({ page: { limit: 50, cursor } });
    active(signal);
    for (const { agent } of page.entries) {
      if (!agent.workspaceId) continue;
      try {
        const pair = identity(agent);
        pairs.push({ agentId: agent.id, workspaceId: agent.workspaceId, session: pair.harness + ":" + pair.sid });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
      }
    }
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
  } while (cursor);

  const checks = [];
  if (!pairs.length) return { state: "badges", checks: [] };
  const board = await discover(signal);
  for (let i = 0; i < pairs.length; i += 50) {
    const batch = pairs.slice(i, i + 50);
    const query = batch.map(p => "session=" + p.session).join("&");
    const body = await board.get("/api/paseo/checks?" + query);
    active(signal);
    if (!Array.isArray(body.checks)) throw new Refusal("update-compass");
    if (body.checks.length !== batch.length) throw new Refusal("unavailable");
    for (const [index, { agentId, workspaceId, session }] of batch.entries()) {
      const item = body.checks[index];
      checkedKey(session, item);
      checks.push({ agentId, workspaceId, ...required(badge, item) });
    }
  }
  return { state: "badges", checks };
}
