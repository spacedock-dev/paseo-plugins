// Serves the Review origins rr on this computer is paired with, so the client can tell review links from
// other links without a request per message.
import { ORIGINS_REFRESH_MS } from "../shared/review";
import { pairedOrigins } from "./relay";

/**
 * Sends the paired origins now, then again whenever a look every `refreshMs` finds them changed, until
 * `signal` aborts.
 */
export async function watchOrigins(
  push: (event: { paired: string[] }) => Promise<void>,
  signal: AbortSignal,
  refreshMs: number = ORIGINS_REFRESH_MS,
): Promise<void> {
  if (signal.aborted) return;
  let last = await pairedOrigins();
  if (signal.aborted) return;
  await push({ paired: last });
  // The subscriber may have left while the first event was on its way: start no timer then.
  if (signal.aborted) return;
  const timer = setInterval(() => {
    void pairedOrigins().then(async (now) => {
      if (signal.aborted || now.join("\n") === last.join("\n")) return;
      // Counted as sent only once it was; a failed push is tried again on the next look.
      await push({ paired: now }).then(
        () => {
          last = now;
        },
        () => {},
      );
    });
  }, refreshMs);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
}
