// Spacedock Review's mark (the Subspace "S" of stacked bars with the amber signal), as inline SVG for
// Paseo's Icon. Derived from the Subspace mark Review Web serves as /web/favicon.svg. Like Review Web's toolbarMark(), the bars take the
// theme's dim text colour and the signal takes the accent.
import type { PluginSvgIcon } from "@getpaseo/plugin/client";

function mark(bar: string, signal: string): PluginSvgIcon {
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="36 38 126 104"><rect x="64" y="46" width="72" height="8" rx="4" fill="${bar}"/><rect x="44" y="66" width="58" height="8" rx="4" fill="${bar}"/><rect x="52" y="86.5" width="93" height="8" rx="4" fill="${signal}"/><circle cx="144" cy="90.5" r="10" fill="${signal}" opacity="0.15"/><circle cx="144" cy="90.5" r="5.5" fill="${signal}"/><rect x="96" y="106" width="48" height="8" rx="4" fill="${bar}"/><rect x="48" y="126" width="76" height="8" rx="4" fill="${bar}"/></svg>`,
  };
}

export const REVIEW_MARK_LIGHT = mark("#4a4d54", "#cd9219");
export const REVIEW_MARK_DARK = mark("#9fa2a5", "#f4be4f");

/** The mark in a surface's icon colour, with the amber signal kept: for the tab and menus. */
export function markIn(color: string): PluginSvgIcon {
  return mark(/^#[0-9a-f]{3,8}$/i.test(color) ? color : "#888888", "#d97706");
}
