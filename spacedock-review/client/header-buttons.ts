// The Spacedock Review button in every workspace header. Paseo adds a header button to one workspace,
// so the plugin lists the workspaces, adds one button each, and follows workspace updates to add a
// button to each new workspace and remove the one of a workspace that goes away.
import type { PluginButton, PluginButtonRegistration, PluginClientContext, PluginText } from "@getpaseo/plugin/client";

export const HOME_BUTTON_ID = "review-home";

type Client = Pick<PluginClientContext, "addHeaderButton"> & {
  paseo: { workspaces: Pick<PluginClientContext["paseo"]["workspaces"], "list" | "subscribe"> };
};

/**
 * Adds `button(workspaceId)` to the header of every workspace of the plugin's host, now and as they are
 * created. Returns the cleanup that removes every button and stops following updates.
 */
export function addHeaderButtons(client: Client, button: (workspaceId: string) => PluginButton<PluginText>): () => void {
  const buttons = new Map<string, PluginButtonRegistration<PluginText>>();
  const gone = new Set<string>();
  let stopped = false;
  let release: (() => Promise<void>) | undefined;

  const add = (workspaceId: string) => {
    if (stopped || gone.has(workspaceId) || buttons.has(workspaceId)) return;
    buttons.set(workspaceId, client.addHeaderButton({ id: HOME_BUTTON_ID, workspaceId, button: button(workspaceId) }));
  };
  const remove = (workspaceId: string) => {
    gone.add(workspaceId);
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert") {
      gone.delete(update.workspace.id);
      add(update.workspace.id);
    } else {
      remove(update.id);
    }
  });

  void (async () => {
    // The first page also asks the daemon to stream workspace updates, so new workspaces arrive above.
    const first = await client.paseo.workspaces.list({ subscribe: {}, page: { limit: 200 } });
    release = () => first.subscription.release();
    if (stopped) return void release().catch(() => {});
    let page: { entries: { id: string }[]; pageInfo: { hasMore: boolean; nextCursor: string | null } } = first;
    for (;;) {
      for (const workspace of page.entries) add(workspace.id);
      const cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
      if (!cursor || stopped) return;
      page = await client.paseo.workspaces.list({ page: { limit: 200, cursor } });
    }
  })().catch((error: unknown) => console.error("Spacedock Review: could not list workspaces for header buttons", error));

  return () => {
    stopped = true;
    unsubscribe();
    void release?.().catch(() => {});
    for (const registration of buttons.values()) registration.remove();
    buttons.clear();
  };
}
