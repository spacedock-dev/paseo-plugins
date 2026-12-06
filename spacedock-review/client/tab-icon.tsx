import type { PluginIconProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { markIn } from "./mark";

/** The Review tab's icon: Spacedock Review's mark, tinted like the icons around it. */
export function ReviewTabIcon({ size, color }: PluginIconProps) {
  return <Icon icon={markIn(color)} size={size} />;
}
