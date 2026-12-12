import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";

function CompassPanel({ theme }: PluginWorkspacePanelProps) {
  return (
    <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground }}>Compass is not connected yet.</Text>
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  return client.addWorkspacePanel({
    id: "compass",
    title: "Compass",
    icon: "Compass",
    locations: ["explorer"],
    Component: CompassPanel,
  });
}
