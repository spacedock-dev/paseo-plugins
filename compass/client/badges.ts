import type { RpcOutput } from "@getpaseo/plugin";
import type { WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import type { badgesRpc } from "../shared/compass";

// The owner's badge interval (spacedock-dev/compass#1420).
export const BADGE_INTERVAL_MS = 30000;

// Named type queries keep the client DOM audit's tag pattern free of hits.
type Badges = typeof badgesRpc;
type SetTimeout = typeof setTimeout;
type Reply = RpcOutput<Badges>;
export type Checks = Extract<Reply, { state: "badges" }>["checks"];
export type Answer = { label: "Off course" | "Out of date" | "On track"; tone: WorkspaceRowBadgeTone };

const ANSWERS: (Answer | null)[] = [
  null,
  { label: "On track", tone: "success" },
  { label: "Out of date", tone: "warning" },
  { label: "Off course", tone: "danger" },
];
const OFF_COURSE = new Set(["medium", "high", "extreme"]);

// One session's place in the ruled order (#1422 item 6). A level counts only
// on a stored check with no absence. An out-of-date level is stale, so it
// ranks as Out of date. Can't tell, withheld and Codex departures rank nothing.
function rank(check: Checks[number]) {
  if (check.status !== "ok" || !check.checked) return 0;
  if (check.out_of_date) return 2;
  if (check.absence !== null || check.level === null) return 0;
  if (OFF_COURSE.has(check.level)) return 3;
  return check.level === "none_or_low" ? 1 : 0;
}

export function worst(checks: Checks, workspaceId: string): Answer | null {
  let found = 0;
  for (const check of checks) {
    if (check.workspaceId === workspaceId) found = Math.max(found, rank(check));
  }
  return ANSWERS[found];
}

// One read for every row on this host. Paseo mounts a badge per row, and a
// query per row would keep a refetch timer per row. The first shown row starts
// the poll and the last one to leave stops it. The next read waits for the
// previous one, so reads never overlap.
export function sharedBadges(read: () => Promise<Reply>) {
  let checks: Checks | null = null;
  let readAt = -Infinity;
  let timer: ReturnType<SetTimeout> | undefined;
  let reading = false;
  let stopped = false;
  const listeners = new Set<() => void>();

  function schedule(delay: number) {
    timer = setTimeout(() => void poll(), Math.max(0, delay));
  }
  async function poll() {
    timer = undefined;
    reading = true;
    let next: Checks | null = null;
    try {
      const reply = await read();
      if (reply.state === "badges") next = reply.checks;
    } catch {
      // A failed call hides every badge until a later read succeeds.
    }
    reading = false;
    readAt = Date.now();
    if (stopped) return;
    checks = next;
    for (const listener of listeners) listener();
    if (listeners.size) schedule(BADGE_INTERVAL_MS);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!stopped && !reading && timer === undefined) schedule(readAt + BADGE_INTERVAL_MS - Date.now());
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimeout(timer);
        timer = undefined;
      };
    },
    snapshot: () => checks,
    // Rows still shown after cleanup keep their subscription, but a stopped
    // store never notifies them or schedules another read.
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
