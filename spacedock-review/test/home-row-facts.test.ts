// A Home row's facts line (file · age · expiry). The age and the expiry never shrink. On a compact Home
// the file name, the age and the expiry are three one-line items in a wrapping row: what does not fit
// moves whole to the next line, and the file name keeps the first. Otherwise the file name and
// "· age · expiry" are two texts on one line, and the file name is cut short. Rows here are
// demo data. No renderer runs here: the narrow-layout cases apply flex-wrap's line breaking to the
// row's own style props.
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

/** The facts line: the style of the View that holds it, and its texts. */
function factsLine(r: HomeRow, compact: boolean) {
  const els = all(Row({ look, row: r, onOpen: vi.fn(), onCopy: vi.fn(), compact }));
  // The first text is the title; the rest make the facts line, the children of one View.
  const texts = els.filter((el) => el.type === "Text").slice(1);
  const line = els.find(
    (el) => el.type === "View" && [el.props.children].flat(Infinity as 1).some((c) => c === texts[0]),
  )!;
  return { style: flat(line.props.style), texts };
}
/** The facts line's texts on a compact Home: text, shrink and line count for each. */
function facts(r: HomeRow) {
  return factsLine(r, true).texts.map((el) => ({
    text: textOf(el),
    shrink: flat(el.props.style).flexShrink,
    lines: el.props.numberOfLines,
  }));
}

describe("a Home row keeps its age and expiry whole and lets the file name give way", () => {
  it("an active published row: the file name (with the separator) may shrink, the age and 'expires in …' may not", () => {
    expect(facts(row({}))).toEqual([
      { text: "offline-sync-queue-migration-plan-v2.md\u00a0·\u00a0", shrink: 1, lines: 1 },
      { text: "2 d ago\u00a0·\u00a0", shrink: 0, lines: 1 },
      { text: "expires in 5 d", shrink: 0, lines: 1 },
    ]);
  });

  it("an expired opened row keeps 'expired' in a text that does not shrink", () => {
    const [, ...rest] = facts(row({ source: "opened", openedAt: new Date(Date.now() - 3_600_000).toISOString(), state: "expired" }));
    expect(rest).toEqual([
      { text: "opened 1 h ago\u00a0·\u00a0", shrink: 0, lines: 1 },
      { text: "expired", shrink: 0, lines: 1 },
    ]);
  });

  it("a row with no file name shows the age and expiry alone, without a leading separator", () => {
    expect(facts(row({ documentName: null }))).toEqual([
      { text: "2 d ago\u00a0·\u00a0", shrink: 0, lines: 1 },
      { text: "expires in 5 d", shrink: 0, lines: 1 },
    ]);
  });
});

/**
 * Flex line breaking as CSS and Yoga do it for a row: items are laid out at their content width, a
 * `flexWrap: "wrap"` row starts a new line when the next item does not fit, and on each line that still
 * overflows, items with flexShrink > 0 give up the overflow in proportion to shrink times width. Text
 * widths use a 7.2 px monospace cell (12 px mono). Returns each item's line and whether it stays whole.
 */
function layOut(style: Record<string, unknown>, texts: El[], width: number) {
  // The model is for a horizontal row; the facts line must be one.
  expect(style.flexDirection).toBe("row");
  const CELL = 7.2;
  const items = texts.map((el) => ({
    text: textOf(el),
    basis: textOf(el).length * CELL,
    shrink: Number(flat(el.props.style).flexShrink ?? 0),
  }));
  const lines: (typeof items)[] = [[]];
  let used = 0;
  for (const item of items) {
    if (style.flexWrap === "wrap" && lines.at(-1)!.length > 0 && used + item.basis > width) {
      lines.push([]);
      used = 0;
    }
    lines.at(-1)!.push(item);
    used += item.basis;
  }
  return lines.flatMap((line, n) => {
    const over = line.reduce((sum, i) => sum + i.basis, 0) - width;
    // Items that do not shrink stay whole only while they fit the line by themselves.
    const fixed = line.filter((i) => i.shrink === 0).reduce((sum, i) => sum + i.basis, 0);
    return line.map((i) => ({
      text: i.text,
      line: n + 1,
      whole: over <= 0 || (i.shrink === 0 && fixed <= width),
      // The line fits the column once its shrinkable items gave way.
      fits: fixed <= width,
    }));
  });
}

// The facts line's width on a 390 px phone, about 265 px (the row's padding, icon and copy button take
// the rest), and the reading column on a desktop.
const PHONE = 265;
const DESKTOP = 640;

describe("on a narrow row the age and expiry wrap to a second line instead of squeezing the file name", () => {
  const cases: [string, Partial<HomeRow>][] = [
    ["an active opened row", { documentName: "billing.md", source: "opened", openedAt: new Date(Date.now() - 7 * 3_600_000).toISOString() }],
    ["an active published row", { documentName: "offline-sync.md", createdAt: new Date(Date.now() - 86_400_000).toISOString() }],
    ["an expired published row", { documentName: "export-to-pdf-layout.md", state: "expired" }],
  ];
  it.each(cases)("%s: the file name stays whole on line 1, the age and expiry whole after it", (_name, over) => {
    const { style, texts } = factsLine(row(over), true);
    const [name, ...when] = layOut(style, texts, PHONE);
    expect(name).toMatchObject({ line: 1, whole: true, fits: true });
    for (const item of when) expect(item).toMatchObject({ whole: true, fits: true });
    expect(Math.max(...when.map((i) => i.line))).toBe(2);
    expect(when.at(-1)!.text).toMatch(/^(expires in \d+ [a-z]+|expired)$/);
  });

  it("a file name wider than the row on its own is cut short on line 1; the expiry stays whole on line 2", () => {
    const { style, texts } = factsLine(row({}), true);
    const [name, ...when] = layOut(style, texts, PHONE);
    expect(name).toMatchObject({ line: 1, whole: false, fits: true });
    expect(when.map((i) => [i.text, i.line, i.whole])).toEqual([
      ["2 d ago\u00a0·\u00a0", 2, true],
      ["expires in 5 d", 2, true],
    ]);
  });

  it("a short line that fits stays on one line, nothing cut", () => {
    const { style, texts } = factsLine(row({ documentName: "pdf-export.md", state: "expired" }), true);
    expect(layOut(style, texts, PHONE).map((i) => [i.line, i.whole])).toEqual([
      [1, true],
      [1, true],
      [1, true],
    ]);
  });

  it("on a desktop row the facts stay on one line, nothing cut", () => {
    for (const [, over] of cases) {
      const { style, texts } = factsLine(row(over), false);
      expect(layOut(style, texts, DESKTOP).map((i) => [i.line, i.whole])).toEqual([
        [1, true],
        [1, true],
      ]);
    }
  });
});

describe("the same file name, too long for the row, on a compact and a desktop Home", () => {
  const LONG = "field-notes-offline-sync-queue-migration-plan-for-the-v2-rollout.md";

  it("compact: the name keeps line 1 (cut short), the expiry is whole on line 2", () => {
    const { style, texts } = factsLine(row({ documentName: LONG }), true);
    expect(layOut(style, texts, PHONE).map((i) => [i.text, i.line, i.whole])).toEqual([
      [`${LONG}\u00a0·\u00a0`, 1, false],
      ["2 d ago\u00a0·\u00a0", 2, true],
      ["expires in 5 d", 2, true],
    ]);
  });

  it("desktop: one line, the name cut short, the expiry whole on line 1", () => {
    const { style, texts } = factsLine(row({ documentName: LONG }), false);
    expect(layOut(style, texts, DESKTOP).map((i) => [i.text, i.line, i.whole])).toEqual([
      [LONG, 1, false],
      ["\u00a0· 2 d ago · expires in 5 d", 1, true],
    ]);
  });

  it("desktop rows keep the line as it was: name, then '· age · expiry'", () => {
    expect(factsLine(row({}), false).texts.map((el) => [textOf(el), flat(el.props.style).flexShrink])).toEqual([
      ["offline-sync-queue-migration-plan-v2.md", 1],
      ["\u00a0· 2 d ago · expires in 5 d", 0],
    ]);
  });
});

describe("on a very narrow compact row the expiry moves to its own line rather than overflow", () => {
  it("an opened row in 200 px: 'opened 59 min ago' and 'expires in 6 d' each fit a line, nothing overflows", () => {
    const { style, texts } = factsLine(
      row({
        documentName: "billing.md",
        source: "opened",
        openedAt: new Date(Date.now() - 59 * 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 6 * 86_400_000 + 3_600_000).toISOString(),
      }),
      true,
    );
    const laid = layOut(style, texts, 200);
    expect(laid.map((i) => [i.text, i.line, i.whole, i.fits])).toEqual([
      ["billing.md\u00a0·\u00a0", 1, true, true],
      ["opened 59 min ago\u00a0·\u00a0", 2, true, true],
      ["expires in 6 d", 3, true, true],
    ]);
    // No line starts with the separator.
    for (const item of laid) expect(item.text.startsWith("·")).toBe(false);
  });
});
