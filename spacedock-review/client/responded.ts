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

/**
 * One card's sender. It is held by one card instance, never shared by share link, so two cards for
 * the same review keep their own state. A press while sending does nothing. The send waits in the
 * agent's queue, so a running turn and a pending permission prompt are left alone. A retry after a
 * failure reuses the message id, so a send that did reach the host is not delivered twice; a success
 * takes a new id, so a later press is a new response.
 */
export function createResponder(deps: {
  send: SendToAgent;
  onState(state: RespondState): void;
  onError(message: string): void;
  newId?: () => string;
  giveUpMs?: number;
}) {
  let state: RespondState = "idle";
  let messageId: string | null = null;
  const set = (next: RespondState) => {
    state = next;
    deps.onState(next);
  };
  return {
    state: () => state,
    messageId: () => messageId,
    /** Sends once; resolves true when the host accepted it. */
    async press(text: string): Promise<boolean> {
      if (state === "sending") return false;
      const id = (messageId ??= (deps.newId ?? newMessageId)());
      set("sending");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), deps.giveUpMs ?? SEND_GIVE_UP_MS);
      });
      try {
        await Promise.race([deps.send(text, { activeTurnBehavior: "queue", messageId: id }), giveUp]);
      } catch (error) {
        set("idle");
        deps.onError(respondFailedMessage(error));
        return false;
      } finally {
        clearTimeout(timer);
      }
      messageId = null;
      set("sent");
      return true;
    },
  };
}
