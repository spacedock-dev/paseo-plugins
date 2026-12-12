import { nodeSignal } from "./request";
import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { badge, badgesRpc, harness, panel, panelRpc, sid, type Failure } from "../shared/compass";
import { discover, object, Refusal, required } from "./board";

type Who = RpcInput<typeof panelRpc>;
type Agent = {
  id: string; workspaceId?: string; provider: string;
  runtimeInfo?: { sessionId?: string | null };
};
export type Context = PluginHandlerContext & { signal: AbortSignal };

export async function respond<T>(run: (signal: AbortSignal) => Promise<T>, stop: AbortSignal): Promise<T | Failure> {
  // Leave time for Paseo to deliver the answer inside its 30-second RPC limit.
  const signal = nodeSignal.any([stop, nodeSignal.timeout(25000)]);
  try {
    return await run(signal);
  } catch (error) {
    return { state: error instanceof Refusal ? error.state : "unavailable" };
  }
}

function identity(agent: Agent) {
  const provider = harness.safeParse(agent.provider);
  if (!provider.success) throw new Refusal("unsupported-provider");
  const session = agent.runtimeInfo?.sessionId;
  if (!session) throw new Refusal("starting");
  if (!sid.safeParse(session).success) throw new Refusal("invalid-request");
  return { harness: provider.data, sid: session };
}

async function lookup(who: Who, { paseo }: Context) {
  const snapshot = await paseo.agents.ref(who.agentId).refresh();
  const agent = snapshot?.agent;
  if (!agent || agent.id !== who.agentId || agent.workspaceId !== who.workspaceId) throw new Refusal("not-found");
  return identity(agent);
}

export async function resolvePanel(who: Who, context: Context) {
  const { signal } = context;
  const pair = await lookup(who, context);
  const board = await discover(signal);
  const body = await board.get("/api/paseo/session?" + new URLSearchParams(pair));
  const data = required(panel, body);
  const { session, reading_route: route, draft } = data;
  const native = pair.sid.toLowerCase();
  const key = session.sid.toLowerCase();
  if (pair.harness !== session.harness || (route && route.harness !== pair.harness) ||
    (key !== native && !(pair.harness === "claude" && key.length === 8 && native.startsWith(key) && session.resume_id?.toLowerCase() === native)) ||
    (pair.harness === "codex" && native.length >= 64)) throw new Refusal("ambiguous");

  // A focused board read can take seconds. Recheck the daemon mapping before
  // publishing the answer or using its short key for a write.
  const latest = await lookup(who, context);
  if (latest.sid !== pair.sid || latest.harness !== pair.harness) throw new Refusal("changed");

  // A binding is only a comparison with a fresh daemon/board lookup. It cannot
  // select a session or direct a request to the previously displayed board.
  const binding = createHash("sha256").update(JSON.stringify([
    board.instance, who.workspaceId, who.agentId, pair, session.sid,
    route?.provider, route?.model, route?.destination, route?.words_destination, draft,
  ])).digest("hex");
  const reason = session.annotation_reading_withheld_reason;
  const stopped: "cancelled" | "failed" = reason?.startsWith("cancelled") ? "cancelled" : "failed";
  const result = {
    state: "panel" as const, panel: data, port: board.port, binding,
    ...(!data.reading_job && reason && data.drift_view.latest_check_withheld === true && { stopped }),
  } satisfies RpcOutput<typeof panelRpc>;
  return { result, board, key: { harness: session.harness, sid: session.sid } };
}

export async function badges({ paseo, signal }: Context): Promise<RpcOutput<typeof badgesRpc>> {
  const pairs: (Who & { session: string })[] = [];
  let cursor: string | undefined;
  do {
    if (signal.aborted) throw new Refusal("unavailable");
    const page = await paseo.agents.list({ page: { limit: 50, cursor } });
    for (const { agent } of page.entries) {
      if (!agent.workspaceId) continue;
      const id = agent.runtimeInfo?.sessionId;
      if (!harness.safeParse(agent.provider).success || !sid.safeParse(id).success) continue;
      pairs.push({ agentId: agent.id, workspaceId: agent.workspaceId, session: agent.provider + ":" + id });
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
    if (!Array.isArray(body.checks)) throw new Refusal("update-compass");
    if (body.checks.length !== batch.length) throw new Refusal("unavailable");
    for (const [index, { agentId, workspaceId, session }] of batch.entries()) {
      const item = body.checks[index];
      if (object(item).session !== session) throw new Refusal("unavailable");
      checks.push({ agentId, workspaceId, ...required(badge, item) });
    }
  }
  return { state: "badges", checks };
}
