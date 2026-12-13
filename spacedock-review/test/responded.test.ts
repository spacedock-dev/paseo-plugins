// The "I've responded" sender behind the chat card's button, tested without a renderer. Demo data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createResponder,
  HOST_UPDATE_PREFIX,
  MAX_UNRESOLVED,
  RESPOND_FAILED,
  RESPOND_LABELS,
  respondFailedMessage,
  RESPONDED_LABEL,
  type RespondState,
  respondButton,
  respondRow,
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

const TAIL = "Please read my decision and comments on that link.";

describe("the fixed message", () => {
  // B1, B6
  it("names the title and share link and starts with a plain word", () => {
    const text = respondedMessage("Demo plan", SHARE);
    expect(text).toBe(`I've responded on Spacedock Review to "Demo plan" (${SHARE}). ${TAIL}`);
    expect(text.startsWith(RESPONDED_PREFIX)).toBe(true);
    expect(text).toMatch(/^[A-Za-z]/);
  });

  // B1, B6 (T5, T6): the exact text for every title input; no title can make it a command or break it up
  const LONG_TITLE = `Demo ${"t".repeat(195)}`;
  const LONG_QUESTION = `Demo question ${"q".repeat(485)}?`;
  it.each([
    ["a shell run", "/sh rm demo", "/sh rm demo"],
    ["a bang", "! demo", "! demo"],
    ["a slash command", "/demo", "/demo"],
    ["a newline", "Line one\nline two", "Line one line two"],
    ["markdown, tags, a mention and CJK", "  `demo` *x* [y](z) <b> @someone 計畫  ", "`demo` *x* [y](z) <b> @someone 計畫"],
    ["quotes", 'Demo "quoted" \'plan\'', 'Demo "quoted" \'plan\''],
    ["an emoji and RTL text", "Demo 🚀 خطة", "Demo 🚀 خطة"],
    ["tabs and runs of spaces", "Demo\t\tplan   two", "Demo plan two"],
    ["the maximum title (200)", LONG_TITLE, LONG_TITLE],
    ["the maximum question (500)", LONG_QUESTION, LONG_QUESTION],
    ["only spaces", "  \n ", "Spacedock Review"],
    ["nothing", "", "Spacedock Review"],
  ])("with %s it sends the exact text, quoted on one line after the prefix", (_name, title, quoted) => {
    const text = respondedMessage(title, SHARE);
    expect(text).toBe(`I've responded on Spacedock Review to "${quoted}" (${SHARE}). ${TAIL}`);
    expect(text).not.toMatch(/^(!|\/)/);
    expect(text).not.toContain("\n");
  });

  // Revision: a v1 card's press and a v2 card's press for the same link say which version was answered
  it("names the card's version when it has one", () => {
    const v1 = respondedMessage("Demo plan", SHARE, 1);
    const v2 = respondedMessage("Demo plan", SHARE, 2);
    expect(v1).toBe(`I've responded on Spacedock Review to "Demo plan" (version 1) (${SHARE}). ${TAIL}`);
    expect(v2).toBe(`I've responded on Spacedock Review to "Demo plan" (version 2) (${SHARE}). ${TAIL}`);
    expect(v1).not.toBe(v2);
  });

  it.each([null, undefined, 0, -1, 1.5, Number.NaN])("leaves the version out when it is %s", (version) => {
    expect(respondedMessage("Demo plan", SHARE, version)).toBe(
      `I've responded on Spacedock Review to "Demo plan" (${SHARE}). ${TAIL}`,
    );
  });
});

describe("the button's look", () => {
  // B2, B4, B7
  it("is I've responded when idle, Sending… (disabled) while sending, Sent to agent after", () => {
    expect(respondButton("idle")).toEqual({ label: RESPONDED_LABEL, icon: "Send", disabled: false });
    expect(respondButton("sending")).toEqual({ label: SENDING_LABEL, icon: "Send", disabled: true });
    expect(respondButton("sent")).toEqual({ label: SENT_LABEL, icon: "Check", disabled: false });
  });

  // B7: the button is sized by every label it can show
  it("lists every label the button shows", () => {
    expect([...RESPOND_LABELS].sort()).toEqual(
      [...new Set((["idle", "sending", "sent"] as const).map((state) => respondButton(state).label))].sort(),
    );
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

  // B4: a host that must be updated says so in its own words; a retry would not help
  it("shows the host's own message when the host must be updated", async () => {
    const upgrade = "Update the Paseo host to queue a message behind a running turn without an agent sender.";
    const { send, settle } = manualSend();
    const { responder, errors } = setup(send);
    const pressed = responder.press("t");
    settle[0].reject(new Error(upgrade));
    await expect(pressed).resolves.toBe(false);
    expect(errors).toEqual([upgrade]);
    expect(responder.state()).toBe("idle");
  });

  it.each([
    ["an upgrade Error", new Error(`${HOST_UPDATE_PREFIX} to demo.`), `${HOST_UPDATE_PREFIX} to demo.`],
    ["an upgrade string", `${HOST_UPDATE_PREFIX} to demo.`, `${HOST_UPDATE_PREFIX} to demo.`],
    ["an offline Error", new Error("offline"), RESPOND_FAILED],
    ["an unknown agent", new Error("Agent not found: demo"), RESPOND_FAILED],
    ["a timeout", new Error("timed out"), RESPOND_FAILED],
    ["an upgrade word later in the text", new Error(`Demo: ${HOST_UPDATE_PREFIX}`), RESPOND_FAILED],
    ["a non-Error object", { message: `${HOST_UPDATE_PREFIX} to demo.` }, RESPOND_FAILED],
    ["undefined", undefined, RESPOND_FAILED],
  ])("the toast for %s", (_name, error, toast) => {
    expect(respondFailedMessage(error)).toBe(toast);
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

describe("a card row's unacknowledged send outlives a remount", () => {
  let rows = 0;
  /** A fresh row for each test: the attempts are kept by row for the whole client session. */
  const freshRow = () => respondRow("h-demo", "a-demo", 1_700_000_000_000 + ++rows, SHARE);
  /** A responder for `row`, as one mount of its card makes it. */
  function mountOn(row: string, send: SendToAgent, ids = { n: 0 }) {
    const states: RespondState[] = [];
    const errors: string[] = [];
    const responder = createResponder({
      send,
      row,
      onState: (state) => void states.push(state),
      onError: (message) => void errors.push(message),
      newId: () => `id-${++ids.n}`,
    });
    return { responder, states, errors };
  }

  // B4, review finding 1: the host accepts the send, its acknowledgment is lost, the card remounts, the person retries
  it("a lost acknowledgment, a remount and a retry reuse one message id", async () => {
    const row = freshRow();
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const first = mountOn(row, send, ids);
    const pressed = first.responder.press("t");
    settle[0].reject(new Error("socket closed"));
    await expect(pressed).resolves.toBe(false);
    // The card scrolls away and back: a new mount of the same row.
    const second = mountOn(row, send, ids);
    expect(second.responder.state()).toBe("idle");
    const retry = second.responder.press("t");
    settle[1].resolve();
    await expect(retry).resolves.toBe(true);
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1"]);
    expect(new Set(calls.map((c) => c.options.messageId)).size).toBe(1);
    expect(second.responder.state()).toBe("sent");
    // Acknowledged: the row's attempt is gone, so a later press, from any mount, is a new response.
    const third = mountOn(row, send, ids);
    expect(third.responder.state()).toBe("idle");
    const later = third.responder.press("t");
    settle[2].resolve();
    await later;
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1", "id-2"]);
  });

  // B2, review finding 1: a remount while the first send still runs shows it and cannot send beside it
  it.each([
    ["accepted", true, "sent"],
    ["lost", false, "idle"],
  ] as const)("a mount during a running send shows Sending…, ignores a press and follows the send (%s)", async (_n, ok, after) => {
    const row = freshRow();
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const first = mountOn(row, send, ids);
    const pressed = first.responder.press("t");
    const second = mountOn(row, send, ids);
    expect(second.responder.state()).toBe("sending");
    await expect(second.responder.press("t")).resolves.toBe(false);
    expect(calls).toHaveLength(1);
    if (ok) settle[0].resolve();
    else settle[0].reject(new Error("timed out"));
    await pressed;
    await flush();
    expect(second.responder.state()).toBe(after);
    expect(second.states).toEqual([after]);
    // Only the mount that pressed tells the person about a failure.
    expect(second.errors).toEqual([]);
    expect(first.errors).toEqual(ok ? [] : [RESPOND_FAILED]);
    if (!ok) {
      const retry = second.responder.press("t");
      settle[1].resolve();
      await retry;
      expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1"]);
    }
  });

  // B1, B2: rows are separate; two cards for one review never share an attempt
  it("another row, even for the same review, keeps its own attempt", async () => {
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const one = mountOn(respondRow("h-demo", "a-demo", 1, SHARE), send, ids);
    const two = mountOn(respondRow("h-demo", "a-demo", 2, SHARE), send, ids);
    const three = mountOn(respondRow("h-demo", "a-other", 1, SHARE), send, ids);
    const four = mountOn(respondRow("h-other", "a-demo", 1, SHARE), send, ids);
    const pressed = [one, two, three, four].map((m) => m.responder.press("t"));
    expect(calls).toHaveLength(4);
    for (const s of settle) s.reject(new Error("offline"));
    await Promise.all(pressed);
    expect(new Set(calls.map((c) => c.options.messageId)).size).toBe(4);
  });

  it("a row without a row id names its host, agent, time and link", () => {
    expect(respondRow("h1", "a1", new Date(5), SHARE)).toBe(JSON.stringify(["h1", "a1", 5, SHARE]));
    expect(respondRow("h1", "a1", new Date(5), SHARE)).toBe(respondRow("h1", "a1", 5, SHARE));
    expect(respondRow("h1", "a1", 5, SHARE)).not.toBe(respondRow("h1", "a1", 6, SHARE));
  });

  // Review round 2, finding 1: two cards can share a host, agent, millisecond and link; the row id tells them apart
  it("a row with a row id is keyed by host, agent and row id, not by time and link", () => {
    expect(respondRow("h1", "a1", 5, SHARE, "card-x-1")).toBe(JSON.stringify(["h1", "a1", "card-x-1"]));
    expect(respondRow("h1", "a1", 5, SHARE, "card-x-1")).not.toBe(respondRow("h1", "a1", 5, SHARE, "card-x-2"));
    expect(respondRow("h1", "a1", 5, SHARE, "card-x-1")).not.toBe(respondRow("h1", "a2", 5, SHARE, "card-x-1"));
    expect(respondRow("h1", "a1", 5, SHARE, "card-x-1")).not.toBe(respondRow("h2", "a1", 5, SHARE, "card-x-1"));
    expect(respondRow("h1", "a1", 5, SHARE, "card-x-1")).toBe(respondRow("h1", "a1", 6, "other", "card-x-1"));
  });

  it("two cards at the same moment for the same link send side by side and keep their own ids", async () => {
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const at = 1_700_000_000_000 + ++rows;
    const one = mountOn(respondRow("h-demo", "a-demo", at, SHARE, `card-r2-${rows}-a`), send, ids);
    const two = mountOn(respondRow("h-demo", "a-demo", at, SHARE, `card-r2-${rows}-b`), send, ids);
    const first = one.responder.press("t");
    const second = two.responder.press("t");
    expect(two.responder.state()).toBe("sending");
    expect(calls).toHaveLength(2);
    settle[0].reject(new Error("socket closed"));
    settle[1].reject(new Error("socket closed"));
    await Promise.all([first, second]);
    // After an ambiguous failure, each card's retry reuses its own id, never the other card's.
    const retryTwo = mountOn(respondRow("h-demo", "a-demo", at, SHARE, `card-r2-${rows}-b`), send, ids).responder.press("t");
    settle[2].resolve();
    await retryTwo;
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-2", "id-2"]);
  });

  // Review round 2, finding 2: the press gives up, then the host acknowledges the original send
  it("a send acknowledged after the press gave up drops the attempt, so a later press is a new response", async () => {
    const row = freshRow();
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const pressed = createResponder({ send, row, onState: () => {}, onError: () => {}, newId: () => `id-${++ids.n}`, giveUpMs: 1 }).press("t");
    await expect(pressed).resolves.toBe(false);
    settle[0].resolve();
    await flush();
    const later = mountOn(row, send, ids);
    expect(later.responder.state()).toBe("idle");
    const fresh = later.responder.press("t");
    settle[1].resolve();
    await expect(fresh).resolves.toBe(true);
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-2"]);
  });

  it("a late acknowledgment never drops a newer attempt for the row", async () => {
    const row = freshRow();
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    const quick = () =>
      createResponder({ send, row, onState: () => {}, onError: () => {}, newId: () => `id-${++ids.n}`, giveUpMs: 1 });
    // id-1 gives up; its retry is acknowledged; a new press (id-2) fails and is kept for its retry.
    await expect(quick().press("t")).resolves.toBe(false);
    const retry = quick().press("t");
    settle[1].resolve();
    await expect(retry).resolves.toBe(true);
    const next = mountOn(row, send, ids).responder.press("t");
    settle[2].reject(new Error("offline"));
    await expect(next).resolves.toBe(false);
    // Now the first send of id-1 is acknowledged at last.
    settle[0].resolve();
    await flush();
    const again = mountOn(row, send, ids).responder.press("t");
    settle[3].resolve();
    await again;
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1", "id-2", "id-2"]);
  });

  it("a late acknowledgment during a retry of the same id keeps the retry followed, then drops the attempt", async () => {
    const row = freshRow();
    const ids = { n: 0 };
    const { send, calls, settle } = manualSend();
    await expect(
      createResponder({ send, row, onState: () => {}, onError: () => {}, newId: () => `id-${++ids.n}`, giveUpMs: 1 }).press("t"),
    ).resolves.toBe(false);
    const retrying = mountOn(row, send, ids);
    const retry = retrying.responder.press("t");
    settle[0].resolve();
    await flush();
    // The retry still runs: a remount follows it and cannot send beside it.
    const watcher = mountOn(row, send, ids);
    expect(watcher.responder.state()).toBe("sending");
    settle[1].reject(new Error("socket closed"));
    await retry;
    // id-1 did reach the host, so the next press is a new response.
    const fresh = mountOn(row, send, ids).responder.press("t");
    settle[2].resolve();
    await fresh;
    expect(calls.map((c) => c.options.messageId)).toEqual(["id-1", "id-1", "id-2"]);
  });

  // Review round 2, finding 3: abandoned failed attempts do not pile up for the client session
  it("keeps at most MAX_UNRESOLVED failed rows, dropping the oldest, and keeps a recent row's id across a remount", async () => {
    const { send, calls, settle } = manualSend();
    const ids = { n: 0 };
    const limit = 50;
    const failed: string[] = [];
    for (let i = 0; i <= limit; i++) {
      const row = freshRow();
      failed.push(row);
      const pressed = mountOn(row, send, ids).responder.press("t");
      settle[i].reject(new Error("offline"));
      await pressed;
    }
    expect(calls).toHaveLength(limit + 1);
    // The newest row, remounted, still retries with its id; the oldest was dropped and gets a new one.
    const newest = mountOn(failed[limit], send, ids).responder.press("t");
    settle[limit + 1].resolve();
    await newest;
    const oldest = mountOn(failed[0], send, ids).responder.press("t");
    settle[limit + 2].resolve();
    await oldest;
    const sent = calls.map((c) => c.options.messageId);
    expect(sent[limit + 1]).toBe(`id-${limit + 1}`);
    expect(sent[limit + 2]).toBe(`id-${limit + 2}`);
    expect(MAX_UNRESOLVED).toBe(limit);
  });

  it("never drops a row whose send is still running", async () => {
    const { send, calls, settle } = manualSend();
    const ids = { n: 0 };
    const running = freshRow();
    const pressed = mountOn(running, send, ids).responder.press("t");
    for (let i = 1; i <= 60; i++) {
      const p = mountOn(freshRow(), send, ids).responder.press("t");
      settle[i].reject(new Error("offline"));
      await p;
    }
    const watcher = mountOn(running, send, ids);
    expect(watcher.responder.state()).toBe("sending");
    await expect(watcher.responder.press("t")).resolves.toBe(false);
    expect(calls).toHaveLength(61);
    settle[0].resolve();
    await expect(pressed).resolves.toBe(true);
  });
});
