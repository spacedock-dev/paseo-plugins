import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { Panel } from "./Panel";
import type { PanelData } from "./types";

function readPanel(): PanelData | null {
  return null;
}

export function CompassPanel({ theme, layout }: PluginWorkspacePanelProps) {
  const data = readPanel();
  if (data) return <Panel data={data} theme={theme} compact={layout.compact} />;
  return (
    <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground }}>Compass is not connected yet.</Text>
    </View>
  );
}
