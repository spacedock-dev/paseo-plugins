import type { PluginClientContribution } from "@getpaseo/plugin/client";
import { CompassPanel } from "./client/data";

const contribute: PluginClientContribution = (client) => {
  return client.addWorkspacePanel({
    id: "compass",
    title: "Compass",
    icon: "Compass",
    locations: ["explorer"],
    Component: CompassPanel,
  });
};

export default contribute;
