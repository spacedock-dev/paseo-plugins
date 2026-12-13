import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { Panel } from "../client/Panel";
import { states } from "./states";

// Only the capture copy gets this selector. Remount to reset scroll, edits and disclosures.
export function CompassPanel({ theme, layout }: PluginWorkspacePanelProps) {
  const [state, select] = useState<keyof typeof states>("off");
  return (
    <View style={{ flex: 1 }}>
      <View key={state} testID={`example-${state}`} style={{ flex: 1 }}>
        <Panel theme={theme} compact={layout.compact} data={states[state]} />
      </View>
      <TextInput accessibilityLabel="Capture example" testID="example-picker"
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, color: theme.colors.foreground }}
        onChangeText={value => { if (Object.hasOwn(states, value)) select(value as keyof typeof states); }} />
    </View>
  );
}
