import type { PluginClientContext, PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { badgesRpc } from "../shared/compass";
import { sharedBadges, worst } from "./badges";

// The worst stored state across a workspace's sessions, on its sidebar row.
// It only reads stored checks and never starts one. The capture harness
// passes demo answers as `read`.
export function addCompassBadge(client: PluginClientContext, read = () => client.rpc(badgesRpc, {})) {
  const store = sharedBadges(read);
  function CompassBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const checks = useSyncExternalStore(store.subscribe, store.snapshot);
    const answer = checks && worst(checks, workspaceId);
    if (!answer) return null;
    return (
      <WorkspaceRowBadge icon="Compass" label={answer.label} tone={answer.tone}
        accessibilityLabel={`Compass: ${answer.label}`} />
    );
  }
  const remove = client.addWorkspaceRowBadgeItem({ id: "compass", title: "Compass", icon: "Compass", Component: CompassBadge });
  return () => {
    remove();
    store.stop();
  };
}
