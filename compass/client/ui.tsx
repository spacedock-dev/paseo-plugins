import { boardRecovery } from "./problems";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

// The minimum host predates the optional appearance scale.
export type Theme = PluginTheme & { fontSize?: { sm: number; base: number; "2xl": number } };

export function styles(theme: Theme) {
  const c = theme.colors;
  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  const font = (fontSize: number, color = c.foreground, leading = 1.45) =>
    ({ fontSize, color, lineHeight: fontSize * leading });
  const border = { borderWidth: 1, borderColor: c.border };
  return {
    c, font, sm, base,
    card: { ...border, backgroundColor: c.surface1, borderRadius: 12, padding: 14 },
    inset: { ...border, backgroundColor: c.surface0, borderRadius: 10, padding: 12, marginTop: 12 },
    rule: { borderTopWidth: 1, borderColor: c.border, marginTop: 12, paddingTop: 10 },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 14 },
    label: font(sm, c.foregroundMuted),
    caption: { ...font(sm, c.foregroundMuted), marginTop: 8 },
    body: font(base),
    why: { ...font(base), marginTop: 6 },
    small: font(base - 0.5),
    question: { ...font(base + 1), fontWeight: "600" },
    word: { ...font(theme.fontSize?.["2xl"] ?? 20), fontWeight: "600", letterSpacing: -0.2, flexShrink: 1 },
    notice: { ...font(base - 1, c.foreground, 1.55), marginVertical: 13 },
  } as const;
}

type StyleFactory = typeof styles;
export const Appearance = createContext<ReturnType<StyleFactory> | null>(null);
export const useStyles = () => useContext(Appearance)!;

export function Button({ label, icon, kind = "secondary", onPress, expanded, selected }: {
  label: string;
  icon?: string;
  kind?: "primary" | "secondary" | "ghost" | "link" | "disclosure" | "privacy";
  onPress?: () => void;
  expanded?: boolean;
  selected?: boolean;
}) {
  const s = useStyles();
  const { c } = s;
  const link = kind === "link" || kind === "disclosure" || kind === "privacy";
  const color = kind === "primary" ? c.surface0 :
    kind === "secondary" || kind === "privacy" ? c.foreground : c.foregroundMuted;
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" disabled={!onPress}
      accessibilityState={{ disabled: !onPress, expanded, selected }} onPress={onPress}
      style={[s.row, link ? { gap: 6 } : { minHeight: 32, paddingHorizontal: 14, borderRadius: 8 },
        kind === "primary" && { backgroundColor: c.foreground },
        kind === "secondary" && { backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border },
        !onPress && { opacity: 0.5 }]}>
      {icon && <Icon name={icon} color={color} size={link ? 14 : 16} />}
      <Text style={{ ...s.font(link ? s.sm : s.base - 0.5, color), fontWeight: link ? "400" : "500", flexShrink: 1 }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Next({ children, heading = true }: { children: ReactNode; heading?: boolean }) {
  const s = useStyles();
  return (
    <View style={[s.inset, { borderStyle: "dashed", paddingVertical: 10, marginTop: 10, borderRadius: 8 }]}>
      {heading && <Text style={[s.small, { fontWeight: "600" }]}>Next step</Text>}
      {typeof children === "string" ? <Text style={s.small}>{children}</Text> : children}
    </View>
  );
}

const direction = "Open the Compass board on the computer running this session.";

export function BoardDirection({ advice, required = false }: { advice: (string | undefined)[]; required?: boolean }) {
  const s = useStyles();
  if (!required && !advice.some(boardRecovery)) return null;
  if (advice.some(sentence => sentence?.includes(direction))) return null;
  return <Text style={s.why}>{direction}</Text>;
}
