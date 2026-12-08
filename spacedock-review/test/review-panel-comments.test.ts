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

  it("two things at once: a long peer comment arrives above an open draft; the draft, selection and composer survive, and the draft's passage is scrolled back into view", () => {
    const document = "Alpha is here.\n\nBeta is here.\n";
    current = snapshotOf(document, []);
    rowOf(render(true), "Beta").tap();
    type(render(true), "draft on beta");

    // Stand-ins for the native views: the ScrollView, its content, and Beta's row, which reports
    // where it is now. Beta's row is 80 high at y=300 in a 400-high view scrolled to the top.
    let tree = render(true);
    const scrollTo = vi.fn();
    const betaAt = { y: 300, height: 80 };
    const scroll = all(tree).find((el) => el.type === "ScrollView")!;
    (scroll.props.ref as { current: unknown }).current = { scrollTo };
    ((scroll.props.children as El).props.ref as { current: unknown }).current = {};
    const betaRow = all(tree).find((el) => el.key === rowOf(tree, "Beta").key)!;
    (betaRow.props.ref as { current: unknown }).current = {
      measureLayout: (_content: unknown, done: (x: number, y: number, w: number, h: number) => void) =>
        done(0, betaAt.y, 335, betaAt.height),
    };
    (scroll.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height: 400 } } });
    expect(scrollTo).not.toHaveBeenCalled();

    // The peer card under Alpha pushes Beta down by 900 without changing Beta's size, count or focus.
    // No layout event is sent for Beta: on the web none comes for a move alone.
    const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    current = snapshotOf(document, [{ quote: "Alpha is here.", author: "Jo", mine: false, body: long }]);
    betaAt.y = 1200;
    tree = render(true);
    expect(bodies(rowOf(tree, "Alpha"))).toEqual([long]);
    expect(rowOf(tree, "Alpha").selected).toBe(false);
    expect(rowOf(tree, "Beta").selected).toBe(true);
    expect(composer(tree)!.props.value).toBe("draft on beta");
    expect(scrollTo).toHaveBeenCalledTimes(1);
    const { y } = scrollTo.mock.calls[0][0] as { y: number };
    expect(betaAt.y).toBeGreaterThanOrEqual(y);
    expect(betaAt.y + betaAt.height).toBeLessThanOrEqual(y + 400);
  });
});

describe("a refresh that changes the comments scrolls only to keep a passage being written on in view", () => {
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
    ["(c) selected with a draft, passage pushed down by a card above", 1, () => {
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
