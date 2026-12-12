// The chat card that spacedock_review_show puts under an agent's reply: Open in panel, Open in browser,
// Copy link and I've responded. Copy link copies the card's own share link and says how it went, as Home's and the
// panel's Copy link do. The card is called as a plain function; no renderer is involved. Demo data only.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FAILED, LINK_COPIED } from "../client/copy-link";
import { RESPOND_FAILED, type RespondState, respondButton } from "../client/responded";

const respondButtonLabel = (state: string) => respondButton(state as RespondState).label;

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: <T>(make: () => T) => make(),
  // Each call is a fresh mount; a set state is not kept. A test may draw the card in a given state.
  useState: <T>(init: T | (() => T)) => [typeof init === "function" ? (init as () => T)() : (spies.respondState ?? init), () => {}],
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
const spies = vi.hoisted(() => ({
  copyText: (_text: string): Promise<void> => Promise.resolve(),
  show: (..._a: unknown[]) => {},
  error: (..._a: unknown[]) => {},
  openExternalUrl: (_url: string) => {},
  open: (_url: string) => {},
  send: (_agentId: string, _text: string, _options: unknown): Promise<void> => Promise.resolve(),
  respondState: undefined as string | undefined,
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  copyText: (text: string) => spies.copyText(text),
  useToast: () => ({ show: (...a: unknown[]) => spies.show(...a), error: (...a: unknown[]) => spies.error(...a) }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: (url: string) => spies.openExternalUrl(url),
  useAgent: () => "w1",
  usePaseo: () => ({
    agents: { ref: (id: string) => ({ send: (text: string, options: unknown) => spies.send(id, text, options) }) },
  }),
}));
vi.mock("../client/review-card", () => ({ useOpenReview: () => (url: string) => spies.open(url) }));

const { ReviewCard } = await import("../client/show-card");

const SHARE = "https://review.spacedock.md/r/demo_card?v=2";
const theme = { colors: new Proxy({}, { get: () => "#000000" }) };

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function all(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!isValidElement(node)) return [];
  return [node as El, ...all((node as El).props.children)];
}
const DEMO = {
  shareUrl: SHARE,
  title: "Demo question?",
  question: "Demo question?",
  documentName: "demo.md",
  version: 1,
  commentCount: 0,
  decision: null as string | null,
};
/** Draws one card (a fresh mount). */
function card(data: Partial<typeof DEMO> = {}, agentId = "a1", compact = false) {
  return ReviewCard({ agentId, item: { data: { ...DEMO, ...data } }, theme, layout: { compact } } as never);
}
/** A card's buttons, by label, in order. */
function buttonsOf(node: ReactNode) {
  return all(node)
    .filter((el) => typeof el.props.label === "string" && typeof el.props.onPress === "function")
    .map((el) => ({
      label: el.props.label as string,
      icon: el.props.icon,
      primary: el.props.primary === true,
      disabled: el.props.disabled === true,
      press: el.props.onPress as () => void,
    }));
}
function buttons() {
  return buttonsOf(card());
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let calls: {
  copied: string[];
  shown: unknown[][];
  errors: unknown[][];
  external: string[];
  opened: string[];
  sent: [string, string, unknown][];
};
beforeEach(() => {
  calls = { copied: [], shown: [], errors: [], external: [], opened: [], sent: [] };
  spies.respondState = undefined;
  spies.send = (agentId, text, options) => {
    calls.sent.push([agentId, text, options]);
    return Promise.resolve();
  };
  spies.copyText = (text) => {
    calls.copied.push(text);
    return Promise.resolve();
  };
  spies.show = (...a) => void calls.shown.push(a);
  spies.error = (...a) => void calls.errors.push(a);
  spies.openExternalUrl = (url) => void calls.external.push(url);
  spies.open = (url) => void calls.opened.push(url);
});

describe("the chat Review card", () => {
  it("has Open in panel, Open in browser, Copy link and I've responded", () => {
    expect(buttons().map((b) => [b.label, b.icon])).toEqual([
      ["Open in panel", "PanelRightOpen"],
      ["Open in browser", "ExternalLink"],
      ["Copy link", "Link"],
      ["I've responded", "Send"],
    ]);
  });

  it("Copy link copies the card's share link and says Link copied, opening nothing", async () => {
    buttons().find((b) => b.label === "Copy link")!.press();
    await flush();
    expect(calls.copied).toEqual([SHARE]);
    expect(calls.shown).toEqual([[LINK_COPIED, { variant: "success" }]]);
    expect(calls.errors).toEqual([]);
    expect(calls.opened).toEqual([]);
    expect(calls.external).toEqual([]);
  });

  it("a refused copy says so and claims nothing was copied", async () => {
    spies.copyText = (text) => {
      calls.copied.push(text);
      return Promise.reject(new Error("denied"));
    };
    buttons().find((b) => b.label === "Copy link")!.press();
    await flush();
    expect(calls.errors).toEqual([[COPY_FAILED]]);
    expect(calls.shown).toEqual([]);
  });

  it("Open in panel and Open in browser still open the card's link, and copy nothing", () => {
    const [panel, browser] = buttons();
    panel.press();
    browser.press();
    expect(calls.opened).toEqual([SHARE]);
    expect(calls.external).toEqual([SHARE]);
    expect(calls.copied).toEqual([]);
    expect(calls.sent).toEqual([]);
  });
});

const respondedOf = (node: ReactNode) => buttonsOf(node).at(-1)!;

describe("I've responded on the chat card", () => {
  // B1
  it("one press sends one message, to the card's own agent, naming that review's title and link", async () => {
    respondedOf(card()).press();
    await flush();
    expect(calls.sent).toHaveLength(1);
    const [agentId, text, options] = calls.sent[0];
    expect(agentId).toBe("a1");
    expect(text).toBe(
      `I've responded on Spacedock Review to "Demo question?" (version 1) (${SHARE}). Please read my decision and comments on that link.`,
    );
    expect(options).toEqual({ activeTurnBehavior: "queue", messageId: expect.any(String) });
    expect(options).not.toHaveProperty("sourceAgentId");
    expect(calls.opened).toEqual([]);
    expect(calls.external).toEqual([]);
    expect(calls.copied).toEqual([]);
  });

  // B1
  it("a press on one card sends nothing for another card or another agent's card", async () => {
    const other = "https://review.spacedock.md/r/demo_other";
    const mine = card({ title: "Demo plan" }, "a1");
    card({ shareUrl: other, title: "Other demo" }, "a1");
    card({ title: "Demo plan" }, "a2");
    respondedOf(mine).press();
    await flush();
    expect(calls.sent.map(([agentId, text]) => [agentId, text.includes("Demo plan"), text.includes(SHARE)])).toEqual([
      ["a1", true, true],
    ]);
  });

  // B1, B2: two cards for the same review are separate instances with separate senders
  it("two cards for the same review each send their own message with their own id", async () => {
    const first = card();
    const second = card();
    respondedOf(first).press();
    respondedOf(second).press();
    await flush();
    expect(calls.sent).toHaveLength(2);
    const [a, b] = calls.sent.map(([, , options]) => (options as { messageId: string }).messageId);
    expect(a).not.toBe(b);
  });

  // B1 (T1-T6): the title falls back as the card's own title does; the exact text for each input
  const LONG_TITLE = `Demo ${"t".repeat(195)}`;
  const LONG_QUESTION = `Demo question ${"q".repeat(485)}?`;
  it.each([
    ["a title", { title: "Demo plan" }, "Demo plan"],
    ["only a question", { title: null, documentName: null, question: "Ship the demo?" }, "Ship the demo?"],
    ["only a document name", { title: null, question: null, documentName: "demo.md" }, "demo.md"],
    ["everything absent", { title: null, question: null, documentName: null }, "Spacedock Review"],
    ["special characters", { title: '/sh `demo` *x* [y](z) <b> "q" @someone 計畫 🚀\nnext' }, '/sh `demo` *x* [y](z) <b> "q" @someone 計畫 🚀 next'],
    ["the maximum title (200)", { title: LONG_TITLE }, LONG_TITLE],
    ["the maximum question (500), no title", { title: null, question: LONG_QUESTION }, LONG_QUESTION],
  ] as [string, Record<string, unknown>, string][])("with %s it sends the exact text", async (_name, data, quoted) => {
    respondedOf(card(data as Partial<typeof DEMO>)).press();
    await flush();
    expect(calls.sent.map(([, text]) => text)).toEqual([
      `I've responded on Spacedock Review to "${quoted}" (version 1) (${SHARE}). Please read my decision and comments on that link.`,
    ]);
  });

  // Revision: a v1 card and a v2 card for the same link send different text; a card with no version names none
  it("names the pressed card's version", async () => {
    respondedOf(card({ version: 1 })).press();
    respondedOf(card({ version: 2 })).press();
    respondedOf(card({ version: null as never })).press();
    await flush();
    expect(calls.sent.map(([, text]) => text)).toEqual([
      `I've responded on Spacedock Review to "Demo question?" (version 1) (${SHARE}). Please read my decision and comments on that link.`,
      `I've responded on Spacedock Review to "Demo question?" (version 2) (${SHARE}). Please read my decision and comments on that link.`,
      `I've responded on Spacedock Review to "Demo question?" (${SHARE}). Please read my decision and comments on that link.`,
    ]);
  });

  // B2: the look follows the state; Pressable is disabled while sending
  it("shows Sending… (disabled) while sending and Sent to agent (pressable) after", () => {
    spies.respondState = "sending";
    expect(respondedOf(card())).toMatchObject({ label: "Sending…", disabled: true });
    spies.respondState = "sent";
    expect(respondedOf(card())).toMatchObject({ label: "Sent to agent", icon: "Check", disabled: false });
  });

  // B4: a failed send shows a toast
  it("a failed send shows an error toast", async () => {
    spies.send = () => Promise.reject(new Error("Agent not found: a1"));
    respondedOf(card()).press();
    await flush();
    expect(calls.errors).toEqual([[RESPOND_FAILED]]);
    expect(calls.shown).toEqual([]);
  });

  // B4: a host that must be updated: the toast is the host's own message, since a retry cannot help
  it("a send the host refuses until it is updated shows the host's message", async () => {
    const upgrade = "Update the Paseo host to queue a message behind a running turn without an agent sender.";
    spies.send = () => Promise.reject(new Error(upgrade));
    respondedOf(card()).press();
    await flush();
    expect(calls.errors).toEqual([[upgrade]]);
  });

  // B5: decided cards and cards with comments still offer it, as do cards with no details
  it.each([
    ["open with comments", { commentCount: 3 }],
    ["approved", { decision: "approve", commentCount: 1 }],
    ["changes requested", { decision: "revise" }],
    ["on hold", { decision: "hold" }],
    ["an unknown decision", { decision: "demo-other" }],
    ["no details", { documentName: null, version: null, commentCount: null, decision: null }],
    ["an older version", { version: 1, shareUrl: `${SHARE}&v=1` }],
  ] as [string, Partial<typeof DEMO>][])("shows it on a card that is %s", async (_name, data) => {
    const responded = respondedOf(card(data as Partial<typeof DEMO>));
    expect(responded).toMatchObject({ label: "I've responded", disabled: false, primary: false });
    responded.press();
    await flush();
    expect(calls.sent).toHaveLength(1);
  });

  // B7: the four buttons sit in one wrapping row; none is fixed wide; only Open in panel is primary
  it.each([true, false])("the button row wraps (compact %s)", (compact) => {
    const node = card({}, "a1", compact);
    const row = all(node).find(
      (el) =>
        el.type === "View" &&
        [el.props.children].flat().filter((c) => isValidElement(c) && typeof (c as El).props.label === "string").length === 4,
    );
    expect(row).toBeDefined();
    const style = row!.props.style as Record<string, unknown>;
    expect(style).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
    expect(style.gap).toBeGreaterThan(0);
    expect(style.rowGap).toBeGreaterThan(0);
    const list = buttonsOf(node);
    expect(list.map((b) => b.primary)).toEqual([true, false, false, false]);
    for (const el of [row!.props.children].flat() as El[]) {
      expect(el.props).not.toHaveProperty("width");
      expect(el.props).not.toHaveProperty("minWidth");
    }
  });

  // B7: the button keeps the width of its longest label in every state, so the row does not reflow
  it.each(["idle", "sending", "sent"])("I've responded is sized by all its labels when %s", (state) => {
    spies.respondState = state;
    const responded = all(card()).find((el) => el.props.label === respondButtonLabel(state));
    expect(responded!.props.sizeLabels).toEqual(["I've responded", "Sending…", "Sent to agent"]);
    const others = all(card()).filter((el) => typeof el.props.label === "string" && el.props.label !== responded!.props.label);
    expect(others).toHaveLength(3);
    for (const other of others) expect(other.props.sizeLabels).toBeUndefined();
  });

  // B7: the shared Button lays every size label out hidden under the shown one, with no height
  it("Button keeps its size labels hidden, with no height, under the shown label", async () => {
    const { Button, lookOf } = await import("../client/ui");
    const look = lookOf(theme as never);
    const texts = (node: ReactNode) => all(node).filter((el) => el.type === "Text");
    const sized = Button({ look, label: "Sending…", sizeLabels: ["I've responded", "Sending…", "Sent to agent"], onPress: () => {} });
    const [shown, ...hidden] = texts(sized);
    expect(shown.props.children).toBe("Sending…");
    expect(shown.props.style).not.toHaveProperty("height");
    expect(hidden.map((el) => el.props.children)).toEqual(["I've responded", "Sending…", "Sent to agent"]);
    for (const el of hidden) {
      expect(el.props.style).toMatchObject({ height: 0, opacity: 0, overflow: "hidden", fontSize: 13 });
      expect(el.props).toMatchObject({ accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" });
    }
    const plain = Button({ look, label: "Copy link", onPress: () => {} });
    expect(texts(plain).map((el) => el.props.children)).toEqual(["Copy link"]);
  });
});
