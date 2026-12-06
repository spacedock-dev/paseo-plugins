// Spacedock Review's brand on top of Paseo's theme. Surfaces, text and borders come from Paseo so
// the panel sits in the app; the Review yellow, the mark and the mono metadata make it
// recognisably Spacedock Review.
import type { PluginTheme } from "@getpaseo/plugin";

// Spacedock Review's accent, from Spacedock's brand tokens (the ones Review Web uses), converted
// from oklch:
//   light --accent oklch(0.70 0.14 78), --accent-strong oklch(0.52 0.13 70), --accent-ink oklch(0.18 0.04 70)
//   dark  --accent oklch(0.83 0.14 82), --accent-ink oklch(0.20 0.03 70)
const LIGHT = { accent: "#cd9219", strong: "#975800", onAccent: "#1d0e00" };
const DARK = { accent: "#f4be4f", strong: "#f4be4f", onAccent: "#1f1306" };

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 1;
  const n = Number.parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface Brand {
  dark: boolean;
  /** Fills: primary buttons, count pills, the selected-passage bar. Text on it is `onAccent`. */
  accent: string;
  onAccent: string;
  /** Text in the brand colour (headings, the wordmark): yellow on dark, a readable amber on light. */
  ink: string;
  /** A faint brand tint for icon tiles, status pills and the selected passage. */
  tint: string;
  /** The background of the passage being commented on: lighter than `tint`, so text stays easy to read. */
  selection: string;
  mono: string;
}

export function brandOf(theme: PluginTheme): Brand {
  const dark = luminance(theme.colors.surface0) < 0.2;
  const t = dark ? DARK : LIGHT;
  return {
    dark,
    accent: t.accent,
    onAccent: t.onAccent,
    ink: t.strong,
    tint: dark ? "rgba(244,190,79,0.14)" : "rgba(205,146,25,0.14)",
    selection: dark ? "rgba(244,190,79,0.06)" : "rgba(205,146,25,0.08)",
    mono: "Menlo, 'JetBrains Mono', 'DejaVu Sans Mono', monospace",
  };
}
