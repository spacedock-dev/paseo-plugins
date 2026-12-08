// A Home row's facts line (file · age · expiry) on a narrow screen: the file name is the part that
// gives way, in its own one-line text that may shrink, and the age and expiry sit in a text that never
// shrinks, so the expiry stays readable. Rows here are demo data.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { HomeRow } from "../shared/review";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  Loading: "Loading",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  copyText: vi.fn(),
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn(), useSubscription: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn(), useQueryClient: vi.fn() }));

const { Row } = await import("../client/home-view");
type Look = Parameters<typeof Row>[0]["look"];
const look = {
  theme: { colors: new Proxy({}, { get: () => "#000000" }) },
  brand: { mono: "monospace", dark: false, tint: "#fff", ink: "#000" },
} as unknown as Look;

const row = (over: Partial<HomeRow>): HomeRow => ({
  shareUrl: "https://review.spacedock.md/r/demo_long",
  title: "Should the sync queue survive an app update?",
  documentName: "offline-sync-queue-migration-plan-v2.md",
  localPath: null,
  source: "published",
  createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  expiresAt: new Date(Date.now() + 5 * 86_400_000 + 3_600_000).toISOString(),
  revokedAt: null,
  openedAt: null,
  state: "active",
  ...over,
});

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function all(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!isValidElement(node)) return [];
  const el = node as El;
  // The row's Pressable takes a style function; its children are plain elements.
  return [el, ...all(el.props.children)];
}
const flat = (style: unknown): Record<string, unknown> =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : ((style as Record<string, unknown>) ?? {});
const textOf = (el: El) => ([] as ReactNode[]).concat(el.props.children).filter((c) => typeof c === "string").join("");

/** The facts line's texts: [text, shrinks?, lines] for each. */
function facts(r: HomeRow) {
  const texts = all(Row({ look, row: r, onOpen: vi.fn(), onCopy: vi.fn() })).filter((el) => el.type === "Text");
  // The first text is the title; the rest make the facts line.
  return texts.slice(1).map((el) => ({
    text: textOf(el),
    shrink: flat(el.props.style).flexShrink,
    lines: el.props.numberOfLines,
  }));
}

describe("a Home row keeps its age and expiry whole and lets the file name give way", () => {
  it("an active published row: the file name may shrink, '· age · expires in …' may not", () => {
    expect(facts(row({}))).toEqual([
      { text: "offline-sync-queue-migration-plan-v2.md", shrink: 1, lines: 1 },
      { text: " · 2 d ago · expires in 5 d", shrink: 0, lines: 1 },
    ]);
  });

  it("an expired opened row keeps 'expired' in the text that does not shrink", () => {
    const [, rest] = facts(row({ source: "opened", openedAt: new Date(Date.now() - 3_600_000).toISOString(), state: "expired" }));
    expect(rest).toEqual({ text: " · opened 1 h ago · expired", shrink: 0, lines: 1 });
  });

  it("a row with no file name shows the age and expiry alone, without a leading separator", () => {
    expect(facts(row({ documentName: null }))).toEqual([{ text: "2 d ago · expires in 5 d", shrink: 0, lines: 1 }]);
  });
});
