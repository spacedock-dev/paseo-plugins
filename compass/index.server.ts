import type { PluginServerContext } from "@getpaseo/plugin/server";

export default function contribute(_server: PluginServerContext) {
  return () => {
    // The disconnected panel has no resources to release.
  };
}
