// The panel's building blocks in Spacedock Review's look on Paseo's theme.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { type Brand, brandOf } from "./brand";
import { REVIEW_MARK_DARK, REVIEW_MARK_LIGHT } from "./mark";

/** The panel's spacing scale, in points. */
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28, xxxl: 36 } as const;

/** Horizontal padding for the panel's content at the current width. */
export const gutterFor = (compact: boolean) => (compact ? SPACE.xl : SPACE.xxl);

/** Longest comfortable line for reading, as Review Web caps its document column. */
export const READING_WIDTH = 720;

export interface Look {
  theme: PluginTheme;
  brand: Brand;
}

export const lookOf = (theme: PluginTheme): Look => ({ theme, brand: brandOf(theme) });

type PressState = { pressed: boolean; hovered?: boolean };

export function Mark({ look, size = 16 }: { look: Look; size?: number }) {
  return <Icon icon={look.brand.dark ? REVIEW_MARK_DARK : REVIEW_MARK_LIGHT} size={size} />;
}

export function ToolButton(props: { look: Look; icon: string; label: string; disabled?: boolean; onPress?(): void }) {
  const c = props.look.theme.colors;
  const off = props.disabled || !props.onPress;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={off}
      onPress={props.onPress}
      style={({ pressed, hovered }: PressState) => ({
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (pressed || hovered) && !off ? c.surface1 : "transparent",
        opacity: off ? 0.35 : 1,
      })}
    >
      <Icon name={props.icon} size={16} color={c.foreground} />
    </Pressable>
  );
}

/** The top bar: back, Home, where you are, when it was fetched, refresh, copy link, and a side tab. */
export function Toolbar(props: {
  look: Look;
  crumb?: string;
  title: string;
  synced?: string | null;
  refreshing?: boolean;
  onBack?(): void;
  onHome?(): void;
  onRefresh?(): void;
  onCopyLink?(): void;
  onNewTab?(): void;
}) {
  const { look } = props;
  const c = look.theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        paddingHorizontal: SPACE.sm,
        height: 48,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <ToolButton look={look} icon="ArrowLeft" label="Back" onPress={props.onBack} />
      <ToolButton look={look} icon="House" label="Reviews home" onPress={props.onHome} />
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.sm,
          minWidth: 0,
          paddingLeft: SPACE.sm,
        }}
      >
        <Mark look={look} size={15} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, color: c.foregroundMuted }}>
          {props.crumb ? `${props.crumb} / ` : ""}
          <Text style={{ color: c.foreground, fontWeight: "600" }}>{props.title}</Text>
        </Text>
      </View>
      {props.synced ? (
        <Text style={{ fontSize: 11, color: c.foregroundMuted, fontFamily: look.brand.mono, marginRight: SPACE.xs }}>
          {props.refreshing ? "updating…" : props.synced}
        </Text>
      ) : null}
      <ToolButton
        look={look}
        icon="RefreshCw"
        label={props.refreshing ? "Refreshing" : "Refresh"}
        disabled={props.refreshing}
        onPress={props.onRefresh}
      />
      {props.onCopyLink ? <ToolButton look={look} icon="Link" label="Copy link" onPress={props.onCopyLink} /> : null}
      {props.onNewTab ? (
        <ToolButton look={look} icon="SquareSplitHorizontal" label="Open in a new tab" onPress={props.onNewTab} />
      ) : null}
    </View>
  );
}

export function Pill(props: { look: Look; text: string; tone?: "brand" | "muted" | "good" | "bad"; dot?: boolean }) {
  const { brand, theme } = props.look;
  const c = theme.colors;
  const tone = props.tone ?? "muted";
  const fg =
    tone === "brand"
      ? brand.ink
      : tone === "good"
        ? c.statusSuccess
        : tone === "bad"
          ? c.statusDanger
          : c.foregroundMuted;
  const bg = tone === "brand" ? brand.tint : tone === "muted" ? c.surface2 : `${fg}22`;
  return (
    <View style={{ borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: bg }}>
      <Text style={{ fontSize: 11.5, fontWeight: "600", color: fg }}>
        {props.dot ? "● " : ""}
        {props.text}
      </Text>
    </View>
  );
}

export function Button(props: {
  look: Look;
  label: string;
  icon?: string;
  primary?: boolean;
  disabled?: boolean;
  /**
   * Every label this button can show. Each is laid out hidden, with no height, under the shown one,
   * so the button keeps the width of the longest at any text size and its row does not reflow.
   */
  sizeLabels?: readonly string[];
  onPress(): void;
}) {
  const { brand, theme } = props.look;
  const c = theme.colors;
  const fg = props.primary ? brand.onAccent : c.foreground;
  const labelStyle = { color: fg, fontSize: 13, fontWeight: props.primary ? ("700" as const) : ("500" as const) };
  const label = <Text style={labelStyle}>{props.label}</Text>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed, hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: props.primary ? brand.accent : c.border,
        backgroundColor: props.primary ? brand.accent : pressed || hovered ? c.surface2 : c.surface0,
        opacity: props.disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      {props.icon ? <Icon name={props.icon} size={14} color={fg} /> : null}
      {props.sizeLabels?.length ? (
        <View>
          {label}
          {props.sizeLabels.map((text) => (
            <Text
              key={text}
              aria-hidden
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ ...labelStyle, height: 0, opacity: 0, overflow: "hidden" }}
            >
              {text}
            </Text>
          ))}
        </View>
      ) : (
        label
      )}
    </Pressable>
  );
}

export function Segmented<T extends string>(props: {
  look: Look;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange(value: T): void;
}) {
  const c = props.look.theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 2,
        backgroundColor: c.surface2,
        borderRadius: 10,
        padding: 3,
        alignSelf: "flex-start",
      }}
    >
      {props.options.map((o) => {
        const on = o.value === props.value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => props.onChange(o.value)}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: on ? c.surface0 : "transparent",
            }}
          >
            <Text
              style={{ fontSize: 13, color: on ? c.foreground : c.foregroundMuted, fontWeight: on ? "600" : "400" }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SectionLabel({ look, children }: { look: Look; children: ReactNode }) {
  return (
    <Text
      style={{
        color: look.theme.colors.foregroundMuted,
        fontSize: 10.5,
        fontWeight: "700",
        letterSpacing: 0.7,
        textTransform: "uppercase",
        fontFamily: look.brand.mono,
      }}
    >
      {children}
    </Text>
  );
}

export function ago(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return null;
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export function until(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const hours = Math.round((Date.parse(iso) - Date.now()) / 3_600_000);
  if (Number.isNaN(hours) || hours < 0) return null;
  return hours < 24 ? `expires in ${hours} h` : `expires in ${Math.round(hours / 24)} d`;
}
