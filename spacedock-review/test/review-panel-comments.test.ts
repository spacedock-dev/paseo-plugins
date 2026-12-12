// Every passage shows its comments under it, selected or not. ReviewPanel is called as a plain
// function with React's state, refs and effect dependencies kept between calls in hook order, as React
// keeps them, so a test can tap a bubble, type a draft, refresh the snapshot and render again; after
// each render the effects whose dependencies changed run, as React runs them after a commit. No
// renderer is involved: the tests read the element tree the panel returns, and stand in for the
// native views a ref would hold. Every name, link and comment here is demo data.
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewComment, ReviewSnapshot } from "../shared/review";

let slots: unknown[] = [];
let cursor = 0;
let pendingEffects: (() => void)[] = [];
type EffectSlot = { deps?: unknown[]; cleanup?: void | (() => void) };
const sameDeps = (a: unknown[] | undefined, b: unknown[] | undefined) =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((d, k) => Object.is(d, b[k]));
/** useMemo as React keeps it: the value made last time, until a dependency changes. */
function memo<T>(make: () => T, deps: unknown[] | undefined): T {
  const i = cursor++;
  const prev = slots[i] as { deps?: unknown[]; value: T } | undefined;
  if (prev && sameDeps(prev.deps, deps)) return prev.value;
  const value = make();
  slots[i] = { deps, value };
  return value;
}
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <T>(fn: T, deps?: unknown[]) => memo(() => fn, deps),
  useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
    const i = cursor++;
    const prev = slots[i] as EffectSlot | undefined;
    if (prev && sameDeps(prev.deps, deps)) return;
    pendingEffects.push(() => {
      if (typeof prev?.cleanup === "function") prev.cleanup();
      slots[i] = { deps, cleanup: effect() };
    });
  },
  useMemo: <T>(make: () => T, deps?: unknown[]) => memo(make, deps),
  useRef: <T>(current: T) => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = { current };
    return slots[i];
  },
  useState: <T>(initial: T) => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    const set = (next: T | ((now: T) => T)) => {
      slots[i] = typeof next === "function" ? (next as (now: T) => T)(slots[i] as T) : next;
    };
    return [slots[i], set];
  },
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(),
  Icon: "Icon",
  Loading: "Loading",
  Markdown: "Markdown",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: vi.fn(),
  useRpc: () => vi.fn(),
  useSubscription: vi.fn(),
  useTabState: () => [{ history: [SHARE_URL], shared: false, seen: 0 }, vi.fn()],
  useWorkspaceLayout: () => ({ get: () => ({ panes: [], tabs: [] }), open: vi.fn(), focus: vi.fn() }),
}));
let current: ReviewSnapshot;
/** The options the panel last passed to useMutation: its onSuccess is what a finished Send runs. */
let mutation: { onSuccess(result: { as: string }, sent: { key: string; quote: string }): void };
vi.mock("@tanstack/react-query", () => ({
  useMutation: (options: typeof mutation) => {
    mutation = options;
    return { mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false };
  },
  useQuery: () => ({ data: current, isPending: false, isError: false, isFetching: false, dataUpdatedAt: 0, refetch: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), isFetching: () => 0, getQueryState: () => undefined }),
}));

const SHARE_URL = "https://review.example.test/r/demo";
const { ReviewPanel } = await import("../client/review-panel");
const { rowQuote, splitBlocks } = await import("../client/blocks");

const theme = { colors: new Proxy({}, { get: () => "#000000" }) };

function snapshotOf(document: string, comments: Partial<ReviewComment>[]): ReviewSnapshot {
  return {
    shareUrl: SHARE_URL,
    briefingId: "brf_demo",
    version: 1,
    question: "Demo question",
    publishedAt: null,
    artifactSha256: null,
    documentName: "demo.md",
    mediaType: "text/markdown",
    document,
    reviewerName: "Lin",
    publisherAccess: false,
    commentSource: "session",
    publisherReadError: null,
    decideUrl: null,
    comments: comments.map((cm, i) => ({
      id: `c${i}`,
      author: "Lin",
      authorKind: "person",
      body: "",
      quote: null,
      receivedAt: null,
      earlierVersion: false,
      mine: true,
      ...cm,
    })),
    decision: null,
    fetchedAt: "2026-01-01T00:00:00Z",
  };
}

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const isEl = (node: unknown): node is El => typeof node === "object" && node !== null && "props" in node;
const named = (el: El, name: string) => typeof el.type === "function" && el.type.name === name;

/** Every element under `node`, depth first, without calling the components it names. */
function all(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!isEl(node)) return [];
  return [node, ...all(node.props.children)];
}

/** One render, as React renders the panel after its state changed, then its changed effects. */
function render(compact = false): El {
  cursor = 0;
  pendingEffects = [];
  const tree = ReviewPanel({ theme, layout: { compact }, workspaceId: "w1", tab: { id: "t1" } } as never) as El;
  for (const effect of pendingEffects.splice(0)) effect();
  return tree;
}

interface Row {
  key: string;
  source: string;
  cards: ReviewComment[];
  count: number;
  selected: boolean;
  hasThread: boolean;
  tap(): void;
}

/** The passages on screen, each with the cards under it and its gutter. */
function rows(tree: El): Row[] {
  return all(tree)
    .filter((el) => Array.isArray(el.props.children) && el.props.children.some((c: unknown) => isEl(c) && named(c, "Gutter")))
    .map((row) => {
      const [text, gutter] = row.props.children as El[];
      const [body, thread] = text.props.children as [El, El | null];
      const cards = all(thread).filter((el) => named(el, "CommentCard"));
      return {
        key: String(row.key),
        source: String(body.props.source ?? body.props.children),
        cards: cards.map((card) => card.props.comment as ReviewComment),
        count: gutter.props.count as number,
        selected: gutter.props.selected as boolean,
        hasThread: thread !== null,
        tap: gutter.props.onPress as () => void,
      };
    });
}

const bodies = (row: Row) => row.cards.map((cm) => cm.body);
const composer = (tree: El) => all(tree).find((el) => el.props.placeholder === "Your comment") ?? null;
const type = (tree: El, text: string) => (composer(tree)!.props.onChangeText as (text: string) => void)(text);
const rowOf = (tree: El, text: string) => {
  const found = rows(tree).find((row) => row.source.includes(text));
  if (!found) throw new Error(`no passage with ${text}`);
  return found;
};

beforeEach(() => {
  slots = [];
});

describe("each passage shows its comments under it, without selecting it", () => {
  it("cards show on first open for 0, 1 and 3 comments, in snapshot order, with nothing selected", () => {
    current = snapshotOf("Nothing to say here.\n\nScope is fixed.\n\nLaunch is Friday. Rollback is manual.\n", [
      { quote: "Scope is fixed.", body: "one" },
      { quote: "Launch is Friday.", body: "first" },
      { quote: "Rollback is manual.", body: "second" },
      { quote: "Launch is Friday. Rollback", body: "third" },
    ]);
    const tree = render();
    const [empty, one, three] = rows(tree);
    expect(rows(tree).some((row) => row.selected)).toBe(false);
    expect(composer(tree)).toBeNull();
    expect(empty).toMatchObject({ count: 0, hasThread: false });
    expect(bodies(empty)).toEqual([]);
    expect(one.count).toBe(1);
    expect(bodies(one)).toEqual(["one"]);
    expect(three.count).toBe(3);
    expect(bodies(three)).toEqual(["first", "second", "third"]);
  });

  it("a table row's, a diagram's and a code fence's cards each sit under their block; the row picker still picks a row", () => {
    const document = [
      "| Region | Owner |",
      "| --- | --- |",
      "| West | Lin |",
      "",
      "```mermaid",
      "graph TD; Plan-->Ship",
      "```",
      "",
      "```js",
      "return 7;",
      "```",
      "",
    ].join("\n");
    const blocks = splitBlocks(document);
    const table = blocks.find((block) => block.kind === "table")!;
    current = snapshotOf(document, [
      { quote: rowQuote(blocks, table, 1).exact, body: "on the row" },
      { quote: "Plan-->Ship", body: "on the diagram" },
      { quote: "return 7;", body: "on the code" },
    ]);
    let tree = render();
    expect(bodies(rowOf(tree, "West"))).toEqual(["on the row"]);
    expect(bodies(rowOf(tree, "Plan-->Ship"))).toEqual(["on the diagram"]);
    expect(bodies(rowOf(tree, "return 7;"))).toEqual(["on the code"]);

    rowOf(tree, "West").tap();
    tree = render();
    const picker = all(tree).find((el) => named(el, "RowPicker"))!;
    expect(picker.props.value).toBe(1);
    expect((picker.props.rows as string[])[1]).toContain("West");
    expect(all(tree).find((el) => el.type === "TextInput")!.props.value).toBe(rowQuote(blocks, table, 1).exact);
    expect(bodies(rowOf(tree, "Plan-->Ship"))).toEqual(["on the diagram"]);
  });

  it("one comment under two identical fences shows under both, while the Comments tab counts it once", () => {
    current = snapshotOf("```\nping()\n```\n\n```\nping()\n```\n", [{ quote: "ping()", body: "both" }]);
    let tree = render();
    const fences = rows(tree);
    expect(fences).toHaveLength(2);
    for (const fence of fences) {
      expect(fence.count).toBe(1);
      expect(bodies(fence)).toEqual(["both"]);
    }
    const tabs = all(tree).find((el) => named(el, "Segmented"))!;
    expect((tabs.props.options as { label: string }[])[1].label).toBe("Comments 1");

    (tabs.props.onChange as (v: string) => void)("comments");
    tree = render();
    expect(all(tree).filter((el) => named(el, "CommentCard"))).toHaveLength(1);
  });

  it("an unplaced comment and a quote-less note have no inline card or count, only the Comments tab", () => {
    current = snapshotOf("Ship on Friday.\n", [
      { quote: "Ship on Tuesday.", body: "unplaced" },
      { quote: null, body: "note" },
    ]);
    let tree = render();
    const [ship] = rows(tree);
    expect(ship).toMatchObject({ count: 0, hasThread: false });
    const tabs = all(tree).find((el) => named(el, "Segmented"))!;
    (tabs.props.onChange as (v: string) => void)("comments");
    tree = render();
    expect(all(tree).filter((el) => named(el, "CommentCard")).map((el) => (el.props.comment as ReviewComment).body)).toEqual([
      "unplaced",
      "note",
    ]);
  });

  it("own and peer cards under a passage keep their names and the you badge", () => {
    current = snapshotOf("Scope is fixed.\n", [
      { quote: "Scope is fixed.", author: "Lin", mine: true, body: "mine" },
      { quote: "Scope is fixed.", author: "Jo", mine: false, body: "peer" },
    ]);
    const cards = all(render()).filter((el) => named(el, "CommentCard"));
    const drawn = cards.map((card) => all((card.type as (p: unknown) => ReactNode)(card.props)));
    const texts = drawn.map((els) => els.filter((el) => el.type === "Text").map((el) => el.props.children));
    const pills = drawn.map((els) => els.filter((el) => named(el, "Pill")).map((el) => el.props.text));
    expect(texts[0]).toContain("Lin");
    expect(pills[0]).toEqual(["you"]);
    expect(texts[1]).toContain("Jo");
    expect(pills[1]).toEqual([]);
  });

  it("a comment that arrives on refresh shows its count and card together, without selecting the passage", () => {
    current = snapshotOf("Scope is fixed.\n", []);
    expect(rows(render())[0]).toMatchObject({ count: 0, hasThread: false });
    current = snapshotOf("Scope is fixed.\n", [{ quote: "Scope is fixed.", author: "Jo", mine: false, body: "late" }]);
    const [row] = rows(render());
    expect(row).toMatchObject({ count: 1, selected: false });
    expect(bodies(row)).toEqual(["late"]);
  });

  it("a draft is open on Alpha while Alpha's and Beta's cards stay visible; only Alpha is selected", () => {
    current = snapshotOf("Alpha is here.\n\nBeta is here.\n", [
      { quote: "Alpha is here.", author: "Lin", mine: true, body: "on alpha" },
      { quote: "Beta is here.", author: "Jo", mine: false, body: "on beta" },
    ]);
    rowOf(render(), "Alpha").tap();
    type(render(), "draft on alpha");
    const tree = render();
    expect(rowOf(tree, "Alpha")).toMatchObject({ selected: true });
    expect(rowOf(tree, "Beta")).toMatchObject({ selected: false });
    expect(bodies(rowOf(tree, "Alpha"))).toEqual(["on alpha"]);
    expect(bodies(rowOf(tree, "Beta"))).toEqual(["on beta"]);
    expect(composer(tree)!.props.value).toBe("draft on alpha");
  });

  it("two things at once: a long peer comment arrives above an open draft; the draft, selection and composer survive", () => {
    const document = "Alpha is here.\n\nBeta is here.\n";
    current = snapshotOf(document, []);
    rowOf(render(true), "Beta").tap();
    type(render(true), "draft on beta");
    const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    current = snapshotOf(document, [{ quote: "Alpha is here.", author: "Jo", mine: false, body: long }]);
    const tree = render(true);
    expect(bodies(rowOf(tree, "Alpha"))).toEqual([long]);
    expect(rowOf(tree, "Alpha").selected).toBe(false);
    expect(rowOf(tree, "Beta").selected).toBe(true);
    expect(composer(tree)!.props.value).toBe("draft on beta");
    // The selected row is still the one whose own layout events run a reveal.
    const beta = all(tree).find((el) => el.key === rowOf(tree, "Beta").key)!;
    const alpha = all(tree).find((el) => el.key === rowOf(tree, "Alpha").key)!;
    expect(beta.props.onLayout).toBeTypeOf("function");
    expect(alpha.props.onLayout).toBeUndefined();
  });
});

describe("the comment bubble says how many comments a passage has", () => {
  it.each([
    [0, "Comment on this passage"],
    [1, "1 comment on this passage"],
    [2, "2 comments on this passage"],
  ])("a count of %i reads %s", (n, label) => {
    const quotes = Array.from({ length: n }, (_, i) => ({ quote: "Scope is fixed.", body: `c${i}` }));
    current = snapshotOf("Scope is fixed.\n", quotes);
    const gutter = all(render()).find((el) => named(el, "Gutter"))!;
    const drawn = (gutter.type as (p: unknown) => El)(gutter.props);
    expect(drawn.props.accessibilityLabel).toBe(label);
  });
});

describe("a refresh that changes other passages' comments schedules no scroll", () => {
  const document = "Alpha is here.\n\nBeta is here.\n\nGamma is here.\n";
  const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
  const onBeta = { quote: "Beta is here.", author: "Lin", mine: true, body: "sent on beta" };

  /** Stands in for the native views, the selected row (Beta) at `betaAt` in a 400-high view. */
  function attach(tree: El, betaAt: { y: number; height: number }) {
    const scrollTo = vi.fn();
    const scroll = all(tree).find((el) => el.type === "ScrollView")!;
    (scroll.props.ref as { current: unknown }).current = { scrollTo };
    ((scroll.props.children as El).props.ref as { current: unknown }).current = {};
    const selectedRow = all(tree).find((el) => el.props.ref && el.props.onLayout && el !== scroll);
    if (selectedRow) {
      (selectedRow.props.ref as { current: unknown }).current = {
        measureLayout: (_content: unknown, done: (x: number, y: number, w: number, h: number) => void) =>
          done(0, betaAt.y, 335, betaAt.height),
      };
    }
    (scroll.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height: 400 } } });
    const scrollAway = (y: number) =>
      (scroll.props.onScroll as (e: unknown) => void)({ nativeEvent: { contentOffset: { y } } });
    return { scrollTo, scrollAway };
  }

  const send = () => {
    const beta = rowOf(render(true), "Beta");
    mutation.onSuccess({ as: "Lin" }, { key: beta.key, quote: "Beta is here." });
    render(true);
    // The refresh after Send brings the sent comment.
    current = snapshotOf(document, [onBeta]);
    const tree = render(true);
    expect(composer(tree)).toBeNull();
    expect(rowOf(tree, "Beta").selected).toBe(true);
  };

  /** Each state, set up from a fresh panel; returns how often the refresh that follows scrolled. */
  const states: [string, number, () => number][] = [
    ["(a) nothing selected", 0, () => {
      const { scrollTo } = attach(render(true), { y: 300, height: 80 });
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(b) selected, composer open, passage fully visible", 0, () => {
      rowOf(render(true), "Beta").tap();
      const { scrollTo } = attach(render(true), { y: 300, height: 80 });
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    // Known gap, tracked separately: a passage with an open draft that a card above pushes out of view
    // is not scrolled back, because a move without a resize schedules no reveal.
    ["(c) selected with a draft, passage pushed down by a card above", 0, () => {
      rowOf(render(true), "Beta").tap();
      type(render(true), "draft on beta");
      const betaAt = { y: 300, height: 80 };
      const { scrollTo } = attach(render(true), betaAt);
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Alpha is here.", author: "Jo", mine: false, body: long }]);
      betaAt.y = 1200;
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(d) after Send, selected, composer closed, reader scrolled away", 0, () => {
      rowOf(render(true), "Beta").tap();
      type(render(true), "draft on beta");
      const { scrollTo, scrollAway } = attach(render(true), { y: 300, height: 80 });
      send();
      scrollAway(1000);
      scrollTo.mockClear();
      current = snapshotOf(document, [onBeta, { quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(e) after Send, selected, composer closed, passage fully visible", 0, () => {
      rowOf(render(true), "Beta").tap();
      type(render(true), "draft on beta");
      const { scrollTo } = attach(render(true), { y: 300, height: 80 });
      send();
      scrollTo.mockClear();
      current = snapshotOf(document, [onBeta, { quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(f) selected, composer closed (never opened), reader scrolled away", 0, () => {
      rowOf(render(true), "Beta").tap();
      render(true);
      // A tap always opens the composer; this state is set directly in the panel's focus.
      const i = slots.findIndex((v) => typeof v === "object" && v !== null && "composing" in v && (v as { composing: boolean }).composing);
      slots[i] = { ...(slots[i] as object), composing: false };
      const tree = render(true);
      expect(composer(tree)).toBeNull();
      expect(rowOf(tree, "Beta").selected).toBe(true);
      const { scrollTo, scrollAway } = attach(tree, { y: 300, height: 80 });
      scrollAway(1000);
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(g) composer open, reader scrolled away, a card arrives below the passage", 0, () => {
      rowOf(render(true), "Beta").tap();
      type(render(true), "draft on beta");
      const { scrollTo, scrollAway } = attach(render(true), { y: 300, height: 80 });
      scrollAway(1000);
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Gamma is here.", author: "Jo", mine: false, body: "on gamma" }]);
      render(true);
      return scrollTo.mock.calls.length;
    }],
    ["(h) composer open, reader scrolled away, a card above pushes the passage down", 0, () => {
      rowOf(render(true), "Beta").tap();
      type(render(true), "draft on beta");
      const betaAt = { y: 300, height: 80 };
      const { scrollTo, scrollAway } = attach(render(true), betaAt);
      scrollAway(1000);
      scrollTo.mockClear();
      current = snapshotOf(document, [{ quote: "Alpha is here.", author: "Jo", mine: false, body: long }]);
      // Beta lands out of view too (the view shows 1000..1400), so a reveal would scroll.
      betaAt.y = 2200;
      render(true);
      return scrollTo.mock.calls.length;
    }],
  ];

  it.each(states)("%s: scrolls %i times", (_name, expected, run) => {
    current = snapshotOf(document, []);
    expect(run()).toBe(expected);
  });
});

/** What a drawn card shows: its Text children, and the quote line among them (the italic one). */
function drawn(card: El) {
  const els = all((card.type as (p: unknown) => ReactNode)(card.props));
  const texts = els.filter((el) => el.type === "Text");
  return {
    texts: texts.map((el) => el.props.children),
    quote: texts.filter((el) => (el.props.style as { fontStyle?: string }).fontStyle === "italic").map((el) => el.props.children),
    pills: els.filter((el) => named(el, "Pill")).map((el) => el.props.text),
  };
}
const inlineCards = (tree: El) => all(tree).filter((el) => named(el, "CommentCard"));
/** Every string the cards draw in Text, whatever its style, so a quote in plain Text still counts. */
const cardStrings = (cards: El[]) =>
  cards.flatMap((card) => drawn(card).texts.flat(Infinity as 1).filter((t) => t != null).map(String));
/** The quote is in no Text the document view's cards draw, and in some Text the Comments tab draws. */
function expectQuoteOnlyInCommentsTab(tree: El, quote: string) {
  for (const text of cardStrings(inlineCards(tree))) expect(text).not.toContain(quote);
  expect(cardStrings(inlineCards(commentsTab(tree)))).toContain(quote);
}
function commentsTab(tree: El): El {
  const tabs = all(tree).find((el) => named(el, "Segmented"))!;
  (tabs.props.onChange as (v: string) => void)("comments");
  return render();
}

describe("the document view never prints a comment's quote; the Comments tab keeps every one", () => {
  // Q1: a quote that is the whole passage, including passages whose whole quote used to show.
  it.each([
    ["a soft-wrapped paragraph", "A paragraph that wraps\nonto a second line.\n", "A paragraph that wraps\nonto a second line."],
    ["a plain ATX heading", "# Plain heading\n", "Plain heading"],
    ["a code fence's body with blank lines", "```sh\n\nrun()\n\n```\n", "\nrun()\n"],
    ["a diagram's body", "```mermaid\ngraph TD\n  A-->B\n```\n", "graph TD\n  A-->B"],
    ["a list item", "- one sentence.\n", "one sentence."],
    ["a Setext heading", "Overview\n---\n", "Overview"],
    ["a quote block", "> Quoted words.\n", "Quoted words."],
    ["a paragraph with bold", "**Bold** words.\n", "Bold words."],
    ["an unclosed fence", "```\nrun()\n", "run()\n"],
    ["a heading with a link", "## [Overview](two words)\n", "Overview"],
  ])("Q1 whole quote on %s: the card under it shows no quote; the Comments tab shows it", (_, document, quote) => {
    current = snapshotOf(document, [{ quote, body: "whole" }]);
    let tree = render();
    const cards = inlineCards(tree);
    expect(cards.map((card) => (card.props.comment as ReviewComment).body)).toEqual(["whole"]);
    expect(drawn(cards[0]).quote).toEqual([]);
    expect(drawn(cards[0]).texts).toContain("whole");
    expectQuoteOnlyInCommentsTab(tree, quote);
    tree = commentsTab(tree);
    expect(drawn(inlineCards(tree)[0]).quote).toEqual([quote]);
  });

  it("Q1 a whole table's text: no quote under the table", () => {
    const document = "| Name | Value |\n| --- | --- |\n| alpha | 1 |\n";
    const blocks = splitBlocks(document);
    const table = blocks.find((block) => block.kind === "table")!;
    const quote = `${rowQuote(blocks, table, 0).exact}\n${rowQuote(blocks, table, 1).exact}`;
    current = snapshotOf(document, [{ quote, body: "whole table" }]);
    const cards = inlineCards(render());
    expect(cards).toHaveLength(1);
    expect(drawn(cards[0]).quote).toEqual([]);
  });

  // Q2: a quote that is part of a passage, which used to show under it.
  const fence = "```js\nconst a = 1;\nreturn 7;\n```\n";
  it.each([
    ["one sentence of a paragraph", "The first one. The second one follows it.\n", "The second one follows it."],
    ["part of a list item", "- first part, second part\n", "first part"],
    ["one item of a list", "- alpha item\n- beta item\n", "beta item"],
    ["part of an ATX heading", "# Launch plan\n", "Launch"],
    ["one line of a Setext heading", "First line\nSecond line\n---\n", "First line"],
    ["one line of a === Setext heading", "First line\nSecond line\n===\n", "Second line"],
    ["one line of a code fence", fence, "return 7;"],
    ["part of a diagram", "```mermaid\ngraph TD; Plan-->Ship\n```\n", "Plan-->Ship"],
    ["part of a quote block", "> Quoted words here.\n", "words here"],
    ["the text beside an image", "![chart](x.png) Sales rose.\n", "Sales rose."],
  ])("Q2 partial quote on %s: the card shows its body, no quote", (_, document, quote) => {
    current = snapshotOf(document, [{ quote, body: "partial", author: "Jo", mine: false, authorKind: "owner" }]);
    let tree = render();
    const cards = inlineCards(tree);
    expect(cards).toHaveLength(1);
    const card = drawn(cards[0]);
    expect(card.quote).toEqual([]);
    expect(card.texts).toEqual(expect.arrayContaining(["Jo", "partial"]));
    expect(card.pills).toEqual(["owner"]);
    expectQuoteOnlyInCommentsTab(tree, quote);
    tree = commentsTab(tree);
    expect(drawn(inlineCards(tree)[0]).quote).toEqual([quote]);
  });

  it("Q2 a table row and a single cell: no quote under the table", () => {
    const document = "| Region | Owner |\n| --- | --- |\n| West | Lin |\n| East | Jo |\n";
    const blocks = splitBlocks(document);
    const table = blocks.find((block) => block.kind === "table")!;
    current = snapshotOf(document, [
      { quote: rowQuote(blocks, table, 2).exact, body: "row" },
      { quote: "West", body: "cell" },
    ]);
    const cards = inlineCards(render());
    expect(cards.map((card) => (card.props.comment as ReviewComment).body)).toEqual(["row", "cell"]);
    for (const card of cards) expect(drawn(card).quote).toEqual([]);
  });

  it("Q2 a partial quote on an earlier version keeps its pill and shows no quote", () => {
    current = snapshotOf("Launch is Friday. Rollback is manual.\n", [
      { quote: "Rollback is manual.", body: "old", earlierVersion: true },
    ]);
    const [card] = inlineCards(render());
    expect(drawn(card).pills).toEqual(["you", "earlier version"]);
    expect(drawn(card).quote).toEqual([]);
  });

  it("Q3 several comments on one passage keep their order, count and roles, none with a quote", () => {
    current = snapshotOf("Launch is Friday. Rollback is manual.\n", [
      { quote: "Launch is Friday.", body: "first", mine: true },
      { quote: "Rollback is manual.", body: "second", author: "Jo", mine: false },
      { quote: "Launch is Friday. Rollback is manual.", body: "third", author: "Ada", authorKind: "owner", mine: false },
      { quote: "Launch is Friday. Rollback", body: "fourth", author: "Bot", authorKind: "agent", mine: false },
    ]);
    const tree = render();
    const [row] = rows(tree);
    expect(row.count).toBe(4);
    expect(bodies(row)).toEqual(["first", "second", "third", "fourth"]);
    const cards = inlineCards(tree).map(drawn);
    expect(cards.map((card) => card.quote)).toEqual([[], [], [], []]);
    expect(cards.map((card) => card.pills)).toEqual([["you"], [], ["owner"], ["agent"]]);
  });

  it("Q3 several comments on one fence and on one table's rows: none with a quote", () => {
    const document = "| Region | Owner |\n| --- | --- |\n| West | Lin |\n| East | Jo |\n\n```js\nconst a = 1;\nreturn 7;\n```\n";
    const blocks = splitBlocks(document);
    const table = blocks.find((block) => block.kind === "table")!;
    current = snapshotOf(document, [
      { quote: rowQuote(blocks, table, 1).exact, body: "west" },
      { quote: rowQuote(blocks, table, 2).exact, body: "east" },
      { quote: "const a = 1;\nreturn 7;\n", body: "whole fence" },
      { quote: "return 7;", body: "one line" },
    ]);
    const tree = render();
    expect(bodies(rowOf(tree, "West"))).toEqual(["west", "east"]);
    expect(bodies(rowOf(tree, "return 7;"))).toEqual(["whole fence", "one line"]);
    for (const card of inlineCards(tree)) expect(drawn(card).quote).toEqual([]);
  });

  it("Q3 one comment under two identical fences shows no quote in either; the Comments tab shows it once with it", () => {
    current = snapshotOf("```\nping()\n```\n\n```\nping()\n```\n", [{ quote: "ping()", body: "both" }]);
    let tree = render();
    const fences = rows(tree);
    expect(fences).toHaveLength(2);
    for (const fence of fences) expect(bodies(fence)).toEqual(["both"]);
    const cards = inlineCards(tree);
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(drawn(card).quote).toEqual([]);
    expectQuoteOnlyInCommentsTab(tree, "ping()");
    tree = commentsTab(tree);
    expect(inlineCards(tree).map((card) => drawn(card).quote)).toEqual([["ping()"]]);
  });

  it.each(["session", "publisher"] as const)(
    "Q4 the Comments tab (%s source) shows every quote verbatim, and none for a quote-less note",
    (source) => {
      const document = "Launch is Friday. Rollback is manual.\n\n```js\nconst a  = 1;\nreturn 7;\n```\n";
      current = {
        ...snapshotOf(document, [
          { quote: "Launch is Friday. Rollback is manual.", body: "whole", authorKind: "owner", mine: false },
          { quote: "Rollback is manual.", body: "partial", authorKind: "agent", mine: false },
          { quote: "const a  = 1;\nreturn 7;\n", body: "fence", mine: true },
          { quote: null, body: "note" },
        ]),
        commentSource: source,
        publisherReadError: source === "publisher" ? "demo error" : null,
      };
      const tree = commentsTab(render());
      expect(inlineCards(tree).map((card) => drawn(card).quote)).toEqual([
        ["Launch is Friday. Rollback is manual."],
        ["Rollback is manual."],
        ["const a  = 1;\nreturn 7;\n"],
        [],
      ]);
    },
  );

  it("Q5 a comment that cannot be placed has no inline card and keeps its quote in the Comments tab", () => {
    current = snapshotOf("Ship on Friday.\n\nShip on Thursday.\n", [
      { quote: "Ship on Tuesday.", body: "missing" },
      { quote: "Ship on Monday.", body: "older", earlierVersion: true },
      { quote: "   ", body: "blank" },
      { quote: null, body: "note" },
    ]);
    let tree = render();
    expect(inlineCards(tree)).toHaveLength(0);
    expect(rows(tree).map((row) => row.count)).toEqual([0, 0]);
    tree = commentsTab(tree);
    expect(inlineCards(tree).map((card) => drawn(card).quote)).toEqual([
      ["Ship on Tuesday."],
      ["Ship on Monday."],
      // A blank quote is printed as it was before this change; only null shows no quote line.
      ["   "],
      [],
    ]);
  });
});
