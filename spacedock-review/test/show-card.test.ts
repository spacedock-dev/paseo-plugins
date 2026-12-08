// The chat card that spacedock_review_show puts under an agent's reply: Open in panel, Open in browser
// and Copy link. Copy link copies the card's own share link and says how it went, as Home's and the
// panel's Copy link do. The card is called as a plain function; no renderer is involved. Demo data only.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FAILED, LINK_COPIED } from "../client/copy-link";

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useMemo: <T>(make: () => T) => make() }));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
const spies = vi.hoisted(() => ({
  copyText: (_text: string): Promise<void> => Promise.resolve(),
  show: (..._a: unknown[]) => {},
  error: (..._a: unknown[]) => {},
  openExternalUrl: (_url: string) => {},
  open: (_url: string) => {},
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  copyText: (text: string) => spies.copyText(text),
  useToast: () => ({ show: (...a: unknown[]) => spies.show(...a), error: (...a: unknown[]) => spies.error(...a) }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: (url: string) => spies.openExternalUrl(url),
  useAgent: () => "w1",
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
/** The card's buttons, by label, in order. */
function buttons() {
  const card = ReviewCard({
    agentId: "a1",
    item: {
      data: {
        shareUrl: SHARE,
        title: "Demo question?",
        question: "Demo question?",
        documentName: "demo.md",
        version: 1,
        commentCount: 0,
        decision: null,
      },
    },
    theme,
    layout: { compact: false },
  } as never);
  return all(card)
    .filter((el) => typeof el.props.label === "string" && typeof el.props.onPress === "function")
    .map((el) => ({ label: el.props.label as string, icon: el.props.icon, press: el.props.onPress as () => void }));
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let calls: { copied: string[]; shown: unknown[][]; errors: unknown[][]; external: string[]; opened: string[] };
beforeEach(() => {
  calls = { copied: [], shown: [], errors: [], external: [], opened: [] };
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
  it("has Open in panel, Open in browser and Copy link", () => {
    expect(buttons().map((b) => [b.label, b.icon])).toEqual([
      ["Open in panel", "PanelRightOpen"],
      ["Open in browser", "ExternalLink"],
      ["Copy link", "Link"],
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
  });
});
