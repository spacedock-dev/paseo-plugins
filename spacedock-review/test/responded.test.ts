// The "I've responded" sender behind the chat card's button, tested without a renderer. Demo data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createResponder,
  RESPOND_FAILED,
  RESPONDED_LABEL,
  type RespondState,
  respondButton,
  SEND_GIVE_UP_MS,
  SENDING_LABEL,
  SENT_LABEL,
  type SendToAgent,
} from "../client/responded";
import { RESPONDED_PREFIX, respondedMessage } from "../shared/responded";

const SHARE = "https://review.spacedock.md/r/demo_responded";

function setup(send: SendToAgent) {
  const states: RespondState[] = [];
  const errors: string[] = [];
  let n = 0;
  const responder = createResponder({
    send,
    onState: (state) => void states.push(state),
    onError: (message) => void errors.push(message),
    newId: () => `id-${++n}`,
  });
  return { responder, states, errors };
}

/** A send the test settles by hand. */
function manualSend() {
  const calls: { text: string; options: Parameters<SendToAgent>[1] }[] = [];
  const settle: { resolve(): void; reject(error: unknown): void }[] = [];
  const send: SendToAgent = (text, options) => {
    calls.push({ text, options });
    return new Promise<void>((resolve, reject) => void settle.push({ resolve, reject }));
  };
  return { send, calls, settle };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => void vi.useRealTimers());

describe("the fixed message", () => {
  // B1, B6
  it("names the title and share link and starts with a plain word", () => {
    const text = respondedMessage("Demo plan", SHARE);
    expect(text).toBe(
      `I've responded on Spacedock Review to "Demo plan" (${SHARE}). Please read my decision and comments on that link.`,
    );
    expect(text.startsWith(RESPONDED_PREFIX)).toBe(true);
    expect(text).toMatch(/^[A-Za-z]/);
  });

  // B6: no title can make it a command or break it up
  it.each(["/sh rm demo", "! demo", "/demo", "Line one\nline two", "  `demo` *x* [y](z) <b> @someone 計畫  "])(
    "keeps the title %j quoted on one line, after the prefix",
    (title) => {
      const text = respondedMessage(title, SHARE);
      expect(text.startsWith(`${RESPONDED_PREFIX} "`)).toBe(true);
      expect(text).not.toMatch(/^(!|\/)/);
      expect(text).not.toContain("\n");
      expect(text).toContain(`(${SHARE})`);
      expect(text).toContain(title.replace(/\s+/g, " ").trim());
    },
  );

  it("still names the review when the title is blank", () => {
    expect(respondedMessage("  \n ", SHARE)).toContain('"Spacedock Review"');
  });
});

describe("the button's look", () => {
  // B2, B4, B7
  it("is I've responded when idle, Sending… (disabled) while sending, Sent to agent after", () => {
    expect(respondButton("idle")).toEqual({ label: RESPONDED_LABEL, icon: "Send", disabled: false });
    expect(respondButton("sending")).toEqual({ label: SENDING_LABEL, icon: "Send", disabled: true });
    expect(respondButton("sent")).toEqual({ label: SENT_LABEL, icon: "Check", disabled: false });
  });

  // B7: no state makes the label much wider than the idle one, so the row does not re-wrap on a press
  it("keeps every label about as wide as I've responded", () => {
    for (const state of ["idle", "sending", "sent"] as const) {
      expect(respondButton(state).label.length).toBeLessThanOrEqual(RESPONDED_LABEL.length);
    }
  });
});

describe("createResponder", () => {
  // B3: it waits in the agent's queue, never interrupting a running turn or clearing a permission prompt
  it("sends with activeTurnBehavior queue and a message id, and nothing else", async () => {
    const { send, calls, settle } = manualSend();
    const { responder } = setup(send);
    const pressed = responder.press("demo text");
    settle[0].resolve();
    await expect(pressed).resolves.toBe(true);
    expect(calls).toEqual([{ text: "demo text", options: { activeTurnBehavior: "queue", messageId: "id-1" } }]);
  });

  // B2
  it("a double press or presses while sending send once", async () => {
    const { send, calls, settle } = manualSend();
    const { responder, states } = setup(send);
    const first = responder.press("t");
    await expect(responder.press("t")).resolves.toBe(false);
    await expect(responder.press("t")).resolves.toBe(false);
    expect(calls).toHaveLength(1);
    expect(responder.state()).toBe("sending");
    settle[0].resolve();
    await first;
    expect(states).toEqual(["sending", "sent"]);
  });

  // B2: a later press is a new response, with a new id
  it("a press after a success sends again with a new message id", async () => {
    const { send, calls, settle } = manualSend();
    const { responder, states } = setup(send);
    const first = responder.press("t");
    settle[0].resolve();
    await first;
    const second = responder.press("t");
    settle[1].resolve();
    await second;
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-2"]);
    expect(states).toEqual(["sending", "sent", "sending", "sent"]);
  });

  // B4: a failure is a toast, and the button works again; the retry keeps the id so the host deduplicates
  it.each([
    ["an error", new Error("offline")],
    ["a non-Error", "socket closed"],
  ])("after %s it says so, goes back to idle, and retries with the same id", async (_name, error) => {
    const { send, calls, settle } = manualSend();
    const { responder, states, errors } = setup(send);
    const first = responder.press("t");
    settle[0].reject(error);
    await expect(first).resolves.toBe(false);
    expect(errors).toEqual([RESPOND_FAILED]);
    expect(responder.state()).toBe("idle");
    const retry = responder.press("t");
    settle[1].resolve();
    await expect(retry).resolves.toBe(true);
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1"]);
    expect(states).toEqual(["sending", "idle", "sending", "sent"]);
    expect(errors).toHaveLength(1);
  });

  // B4
  it("a send that throws at once is a failure too", async () => {
    const { responder, errors } = setup(() => {
      throw new Error("no host");
    });
    await expect(responder.press("t")).resolves.toBe(false);
    expect(errors).toEqual([RESPOND_FAILED]);
    expect(responder.state()).toBe("idle");
  });

  // B4: a send that never settles ends after the host's own timeout, never stuck at Sending…
  it("gives up on a send that never settles, after the host's 150 s timeout", async () => {
    vi.useFakeTimers();
    const { send, calls } = manualSend();
    const { responder, errors } = setup(send);
    const pressed = responder.press("t");
    await vi.advanceTimersByTimeAsync(150_000);
    expect(responder.state()).toBe("sending");
    await vi.advanceTimersByTimeAsync(SEND_GIVE_UP_MS - 150_000);
    await expect(pressed).resolves.toBe(false);
    expect(responder.state()).toBe("idle");
    expect(errors).toEqual([RESPOND_FAILED]);
    const retry = responder.press("t");
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1"]);
    void retry;
  });

  // B2: every card has its own sender, so one card's state never shows on another
  it("two senders keep separate states and ids", async () => {
    const a = manualSend();
    const b = manualSend();
    const one = createResponder({ send: a.send, onState: () => {}, onError: () => {} });
    const two = createResponder({ send: b.send, onState: () => {}, onError: () => {} });
    const pressed = one.press("t");
    expect(one.state()).toBe("sending");
    expect(two.state()).toBe("idle");
    a.settle[0].resolve();
    await pressed;
    void two.press("t");
    await flush();
    expect(a.calls[0].options.messageId).not.toBe(b.calls[0].options.messageId);
    expect(one.state()).toBe("sent");
  });
});
