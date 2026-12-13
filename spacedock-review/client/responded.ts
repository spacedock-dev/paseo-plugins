// "I've responded" on the chat card: tells the agent that showed the card that the person has
// answered the review, so the agent reads the decision and comments without being asked twice.

export const RESPONDED_LABEL = "I've responded";
export const SENDING_LABEL = "Sending…";
export const SENT_LABEL = "Sent to agent";
export const RESPOND_FAILED =
  "Could not tell the agent you responded. Check the connection and press I've responded again.";

/** How the host client starts an error a retry cannot fix: the host itself must be updated. */
export const HOST_UPDATE_PREFIX = "Update the Paseo host";

/** The toast for a failed send: the host's own words when it must be updated, else the generic text. */
export function respondFailedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.startsWith(HOST_UPDATE_PREFIX) ? message : RESPOND_FAILED;
}

/** Longer than the host's own 150 s send timeout, so a send that never settles still ends. */
export const SEND_GIVE_UP_MS = 160_000;

/** Every label the button shows, so it can keep the width of the longest and the row does not reflow. */
export const RESPOND_LABELS = [RESPONDED_LABEL, SENDING_LABEL, SENT_LABEL] as const;

export type RespondState = "idle" | "sending" | "sent";

/** The button's look for each state. */
export function respondButton(state: RespondState): { label: string; icon: string; disabled: boolean } {
  if (state === "sending") return { label: SENDING_LABEL, icon: "Send", disabled: true };
  if (state === "sent") return { label: SENT_LABEL, icon: "Check", disabled: false };
  return { label: RESPONDED_LABEL, icon: "Send", disabled: false };
}

export type SendToAgent = (
  text: string,
  options: { activeTurnBehavior: "queue"; messageId: string },
) => Promise<void>;

function newMessageId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `responded-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** A press whose send has not been acknowledged yet: its message id, and the send while it runs. */
interface Attempt {
  messageId: string;
  inFlight: Promise<boolean> | null;
  /** The host acknowledged a send of this id, perhaps after the press gave up on it. */
  acked: boolean;
}

/** How many card rows keep an unacknowledged attempt; past it the longest-untouched idle ones are dropped. */
export const MAX_UNRESOLVED = 50;

/**
 * Unacknowledged attempts by timeline row, outside any one mounted card: the chat list unmounts rows
 * scrolled away, and a remounted card must still retry with the same id and not send beside a running send.
 * An entry is dropped once the host acknowledges its send, even late, or when it is among the oldest idle
 * entries past MAX_UNRESOLVED.
 */
const unresolved = new Map<string, Attempt>();

/** Keeps `attempt` as the row's newest entry, then drops the oldest idle entries past the bound. */
function keep(attempts: Map<string, Attempt>, key: string, attempt: Attempt): void {
  attempts.delete(key);
  attempts.set(key, attempt);
  for (const [k, a] of attempts) {
    if (attempts.size <= MAX_UNRESOLVED) break;
    if (k !== key && a.inFlight === null) attempts.delete(k);
  }
}

/** Drops the row's entry only while it is still `attempt`, never a newer one. */
function drop(attempts: Map<string, Attempt>, key: string, attempt: Attempt): void {
  if (attempts.get(key) === attempt) attempts.delete(key);
}

/**
 * The stable identity of one card row: its host, its agent and the row id the card carries. Two cards are
 * two rows, even for the same review at the same moment; one card remounted is the same row. A card shown
 * before cards carried a row id falls back to its time and link, the most this plugin has for it.
 */
export function respondRow(
  hostId: string,
  agentId: string,
  timestamp: Date | string | number,
  shareUrl: string,
  rowId?: string,
): string {
  if (rowId) return JSON.stringify([hostId, agentId, rowId]);
  return JSON.stringify([hostId, agentId, new Date(timestamp).getTime(), shareUrl]);
}

/**
 * One card's sender. Its row (see respondRow) is never a share link alone, so two cards for the same review
 * keep their own state. A press while that row is sending does nothing. The send waits in the agent's
 * queue, so a running turn and a pending permission prompt are left alone. Until the host acknowledges a
 * send, a retry reuses its message id, even from a remounted card, so a send that did reach the host is
 * not delivered twice; an acknowledged send drops it, even one acknowledged after the press gave up, so a
 * later press is a new response. The sent mark is the mounted card's own and resets when it remounts.
 */
export function createResponder(deps: {
  send: SendToAgent;
  onState(state: RespondState): void;
  onError(message: string): void;
  /** The card's row; without one the responder keeps its attempt to itself. */
  row?: string;
  newId?: () => string;
  giveUpMs?: number;
}) {
  const attempts = deps.row === undefined ? new Map<string, Attempt>() : unresolved;
  const key = deps.row ?? "";
  let state: RespondState = "idle";
  const set = (next: RespondState) => {
    state = next;
    deps.onState(next);
  };
  // Mounted while an earlier mount's send still runs: show it, and follow how it ends.
  const running = attempts.get(key)?.inFlight;
  if (running) {
    state = "sending";
    void running.then((ok) => {
      if (state === "sending") set(ok ? "sent" : "idle");
    });
  }
  return {
    state: () => state,
    /** Sends once; resolves true when the host accepted it. */
    async press(text: string): Promise<boolean> {
      const earlier = attempts.get(key);
      if (state === "sending" || earlier?.inFlight) return false;
      const attempt: Attempt = earlier ?? { messageId: (deps.newId ?? newMessageId)(), inFlight: null, acked: false };
      keep(attempts, key, attempt);
      set("sending");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), deps.giveUpMs ?? SEND_GIVE_UP_MS);
      });
      const sent = (async () => deps.send(text, { activeTurnBehavior: "queue", messageId: attempt.messageId }))();
      // An acknowledgment after the give-up still delivered this id: drop the attempt once no send of it runs.
      void sent.then(
        () => {
          attempt.acked = true;
          if (attempt.inFlight === null) drop(attempts, key, attempt);
        },
        () => {},
      );
      const outcome = Promise.race([sent, giveUp]).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      attempt.inFlight = outcome.then((o) => o.ok);
      const result = await outcome;
      clearTimeout(timer);
      attempt.inFlight = null;
      if (result.ok || attempt.acked) drop(attempts, key, attempt);
      if (!result.ok) {
        set("idle");
        deps.onError(respondFailedMessage(result.error));
        return false;
      }
      set("sent");
      return true;
    },
  };
}
