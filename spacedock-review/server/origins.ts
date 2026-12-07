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
  let last = await pairedOrigins();
  await push({ paired: last });
  const timer = setInterval(() => {
    void pairedOrigins().then(async (now) => {
      if (signal.aborted || now.join("\n") === last.join("\n")) return;
      last = now;
      await push({ paired: now }).catch(() => {});
    });
  }, refreshMs);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
}
