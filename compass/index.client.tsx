import type { PluginClientContribution } from "@getpaseo/plugin/client";
import { addCompassBadge } from "./client/Badge";
import { CompassPanel } from "./client/data";

const contribute: PluginClientContribution = (client) => {
  const removeBadge = addCompassBadge(client);
  const removePanel = client.addWorkspacePanel({
    id: "compass",
    title: "Compass",
    icon: "Compass",
    locations: ["explorer"],
    Component: CompassPanel,
  });
  return () => {
    removePanel();
    removeBadge();
  };
};

export default contribute;
