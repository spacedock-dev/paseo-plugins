import { Text } from "react-native";
import type { ReviewSnapshot } from "../shared/review";
import { Button, type Look } from "./ui";

export const DECIDE_LABEL = "Decide on the page";
export const READER_NOTICE = "Only the owner decides; pair this computer to decide here.";

/**
 * Where "Decide on the page" goes: the owner's `<shareUrl>#decide`, which Review Web opens at Finish with
 * nothing chosen. Null for a reader. The server sets decideUrl only for the publishing device and the
 * session's own origin; this checks again that it is exactly this review's link and nothing more.
 */
export function decideTarget(snapshot: Pick<ReviewSnapshot, "shareUrl" | "decideUrl">): string | null {
  const { shareUrl, decideUrl } = snapshot;
  if (!decideUrl || decideUrl !== `${shareUrl}#decide`) return null;
  try {
    return new URL(decideUrl).origin === new URL(shareUrl).origin ? decideUrl : null;
  } catch {
    return null;
  }
}

/**
 * The owner gets one button that opens the decision page in his browser; a reader gets a line saying who
 * decides. The plugin itself never decides and never signs in: the device key can be used by any agent on
 * this computer, so the binding press is the owner's, on Review Web, signed in.
 */
export function DecideControl(props: {
  look: Look;
  snapshot: Pick<ReviewSnapshot, "shareUrl" | "decideUrl">;
  open(url: string): void;
}) {
  const target = decideTarget(props.snapshot);
  if (target) {
    return <Button look={props.look} label={DECIDE_LABEL} icon="ExternalLink" onPress={() => props.open(target)} />;
  }
  return <Text style={{ color: props.look.theme.colors.foregroundMuted, fontSize: 12.5 }}>{READER_NOTICE}</Text>;
}
