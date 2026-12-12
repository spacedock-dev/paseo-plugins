import { nodeSignal } from "./server/request";
import type { PluginHandlerContext, PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { RpcInput, SubscriptionEvent } from "@getpaseo/plugin";
import { badgesRpc, cancelRpc, correctionRpc, panelRpc, pressRpc, registerRpc, saveRpc, watch } from "./shared/compass";
import { cancel, corrections, press, save } from "./server/actions";
import { badges, resolvePanel, respond, type Context } from "./server/session";
import { Refusal } from "./server/board";

type Target = RpcInput<typeof panelRpc>;
type Action = Target & { binding: string; revision?: number };

export default function contribute(server: PluginServerContext) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const { compose, register } = corrections();

  const read = (input: Target, { paseo }: PluginHandlerContext, stop: AbortSignal) =>
    respond(async signal => (await resolvePanel(input, { paseo, signal })).result, stop);
  server.handle(panelRpc, (input, context) => read(input, context, signal));
  server.handle(badgesRpc, (_, { paseo }) => respond(signal => badges({ paseo, signal }), signal));

  function action<I extends Action, T>(run: (input: I, current: Awaited<ReturnType<typeof resolvePanel>>,
    context: Context) => Promise<T>) {
    return (input: I, { paseo }: PluginHandlerContext) => respond(async signal => {
      const context = { paseo, signal };
      const current = await resolvePanel(input, context);
      const { panel, binding } = current.result;
      if (input.revision !== undefined && input.revision !== (panel.session.annotation_revision ?? 0)) {
        return { state: "revision-changed" as const, revision: panel.session.annotation_revision ?? 0 };
      }
      if (input.binding !== binding) throw new Refusal("changed");
      return run(input, current, context);
    }, signal);
  }
  server.handle(pressRpc, action(press));
  server.handle(cancelRpc, action(cancel));
  server.handle(saveRpc, action(save));
  server.handle(correctionRpc, action(compose));
  server.handle(registerRpc, action(register));

  const afterTurn = new Set<(agent: { id: string }) => void>();
  const removeHook = server.addHook("agent.turn.after", async ({ agent }) => {
    for (const notify of afterTurn) notify(agent);
  });

  // On 0.20.2 a settled handler promise closes the stream. Return cleanup
  // synchronously and also honor the host's abort on disconnect.
  function subscribe(input: Target, context: PluginSubscriptionContext<SubscriptionEvent<typeof watch>>) {
    const controller = new AbortController();
    const stop = nodeSignal.any([signal, context.signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let turnPending = false;
    function schedule(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(() => void poll(), delay);
    }
    function notify(agent: { id: string }) {
      if (agent.id !== input.agentId) return;
      if (timer) schedule(2000);
      else turnPending = true;
    }
    function cleanup() {
      clearTimeout(timer);
      afterTurn.delete(notify);
      controller.abort();
    }
    async function poll() {
      timer = undefined;
      const result = await read(input, context, stop);
      if (stop.aborted) return;
      try {
        await context.push(result);
      } catch {
        cleanup();
        return;
      }
      if (!stop.aborted) schedule(turnPending || (result.state === "panel" && result.panel.reading_job) ? 2000 : 10000);
      turnPending = false;
    }
    if (!stop.aborted) {
      stop.addEventListener("abort", cleanup, { once: true });
      afterTurn.add(notify);
      void poll();
    }
    return cleanup;
  }
  const handler: (input: Target, context: PluginSubscriptionContext<SubscriptionEvent<typeof watch>>) => void = subscribe;
  server.handle(watch, handler);
  return () => {
    lifetime.abort();
    removeHook();
  };
}
