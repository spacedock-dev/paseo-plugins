// Every passage shows its comments under it, selected or not. ReviewPanel is called as a plain
// function with React's state, refs and effect dependencies kept between calls in hook order, as React
// keeps them, so a test can tap a bubble, type a draft, refresh the snapshot and render again; after
// each render the effects whose dependencies changed run, as React runs them after a commit. No
// renderer is involved: the tests read the element tree the panel returns, and stand in for the
// native views a ref would hold. Every name, link and comment here is demo data.
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
/**
 * The phone the panel runs on: its platform, its status bar, and the keyboard listeners the panel
 * added, so a test can fire keyboard events as React Native sends them. "web" is the desktop app and a
 * wide browser window, where nothing listens.
 */
const device = vi.hoisted(() => ({
  os: "web",
  /** How much less than the panel's position from the root view's top Android's measureInWindow gives: the status bar while it shows. */
  windowShift: 0,
  /** What StatusBar.currentHeight reports on Android: the status bar, or the camera cutout while the bar is hidden. */
  statusBarHeight: 0,
  screen: { width: 390, height: 800 },
  listeners: new Map<string, Set<(event: unknown) => void>>(),
  removed: 0,
  /** The keyboard React Native last announced; its Keyboard.metrics() and isVisible() read only the did-show and did-hide events. */
  shown: null as { endCoordinates: { screenX: number; screenY: number; width: number; height: number } } | null,
  /** Callbacks waiting for the next frame. */
  frames: [] as ((time: number) => void)[],
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Keyboard: {
    addListener: (name: string, listener: (event: unknown) => void) => {
      const named = device.listeners.get(name) ?? new Set();
      device.listeners.set(name, named.add(listener));
      return {
        remove: () => {
          device.removed += 1;
          named.delete(listener);
        },
      };
    },
    isVisible: () => device.shown !== null,
    metrics: () => device.shown?.endCoordinates,
  },
  Dimensions: { get: () => device.screen },
  StatusBar: {
    get currentHeight() {
      return device.statusBarHeight;
    },
  },
  Platform: {
    get OS() {
      return device.os;
    },
  },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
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
  useQuery: (options: { queryKey: string[] }) => options.queryKey[0] === "spacedock-review-stored" ? { data: { document: null, identity: null }, dataUpdatedAt: 8_000_000_000_000, isPending: false } : ({ data: current, isPending: false, isError: false, isFetching: false, dataUpdatedAt: 8_000_000_000_000, refetch: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), isFetching: () => 0, getQueryState: () => undefined }),
}));

const SHARE_URL = "https://review.example.test/r/demo";
const { ReviewPanel } = await import("../client/review-panel");
const { rowQuote, splitBlocks } = await import("../client/blocks");
const { revealOffset } = await import("../client/scroll");
const { SPACE } = await import("../client/ui");
const { LATE_HIDE_MS, SETTLE_MS } = await import("../client/keyboard");
const { MAX_QUOTE_LENGTH, QUOTE_TOO_LONG } = await import("../shared/review");

const theme = { colors: new Proxy({}, { get: () => "#000000" }) };

/** Each read has its own fetch time, as a real reload does. */
let reads = 0;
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
    fetchedAt: new Date(Date.UTC(2026, 0, 1) + (reads += 1) * 1000).toISOString(),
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

/** Stands in for the native views: the selected row at `rowAt` in a ScrollView `viewHeight` high. */
function attach(tree: El, rowAt: { y: number; height: number }, viewHeight = 400) {
  const scrollTo = vi.fn();
  const scroll = all(tree).find((el) => el.type === "ScrollView")!;
  (scroll.props.ref as { current: unknown }).current = { scrollTo };
  ((scroll.props.children as El).props.ref as { current: unknown }).current = {};
  // The selected row is the one other view with a ref and a layout event (on a phone, the panel itself has both too).
  const selectedRow = all(tree).find((el) => el.props.ref && el.props.onLayout && el !== scroll && el !== tree);
  if (selectedRow) {
    (selectedRow.props.ref as { current: unknown }).current = {
      measureLayout: (_content: unknown, done: (x: number, y: number, w: number, h: number) => void) =>
        done(0, rowAt.y, 335, rowAt.height),
    };
  }
  const layoutScroll = (height: number) =>
    (scroll.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height } } });
  layoutScroll(viewHeight);
  const scrollAway = (y: number) =>
    (scroll.props.onScroll as (e: unknown) => void)({ nativeEvent: { contentOffset: { y } } });
  return { scrollTo, scrollAway, layoutScroll };
}

beforeEach(() => {
  slots = [];
  device.os = "web";
  device.windowShift = 0;
  device.statusBarHeight = 0;
  device.screen = { width: 390, height: 800 };
  device.listeners.clear();
  device.removed = 0;
  device.shown = null;
  device.frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => device.frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    device.frames[id - 1] = () => {};
  });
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

describe("on a phone the composer sits right above the keyboard", () => {
  const document = "Alpha is here.\n\nBeta is here.\n";
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs what waits for the next frame. */
  const nextFrame = () => {
    for (const callback of device.frames.splice(0)) callback(16);
  };
  /** The next frame, then Android's wait for a layout of the panel, pass with nothing else happening. */
  const settle = () => {
    nextFrame();
    vi.advanceTimersByTime(SETTLE_MS);
  };
  /**
   * Fires a keyboard event as React Native sends it: its own Keyboard state first, then every listener of
   * that name; then the window settles (see settle), unless `frame` is false.
   */
  const fire = (name: string, keyboard = { screenY: 0, height: 0 }, frame = true) => {
    const event = { endCoordinates: { screenX: 0, width: 390, ...keyboard }, duration: 250, easing: "keyboard" };
    if (name === "keyboardDidShow") device.shown = event;
    if (name === "keyboardDidHide") device.shown = null;
    for (const listener of device.listeners.get(name) ?? []) listener(event);
    if (frame) settle();
  };
  /**
   * The panel at `frame`, from the root view's top (measure's pageY; on an edge-to-edge window, the
   * screen's top); measureInWindow gives it `device.windowShift` higher.
   */
  const placePanel = (tree: El, frame: { y: number; height: number }) => {
    (tree.props.ref as { current: unknown }).current = {
      measure: (done: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void) =>
        done(0, 0, 390, frame.height, 0, frame.y),
      measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) =>
        done(0, frame.y - device.windowShift, 390, frame.height),
    };
  };
  /** The panel's own layout event: the window resized, or the host moved it. */
  const layoutPanel = (tree: El) => (tree.props.onLayout as () => void)();
  const inset = (tree: El) => (tree.props.style as { paddingBottom?: number }).paddingBottom ?? 0;
  const field = (tree: El, label: string) =>
    label === "body"
      ? composer(tree)!
      : label === "as"
        ? all(tree).find((el) => el.props.accessibilityLabel === "Comment as")!
        : all(tree).find((el) => el.type === "TextInput")!;
  const styleOf = (el: El) => Object.assign({}, ...(el.props.style as object[]));
  const button = (tree: El, label: string) => all(tree).find((el) => named(el, "Button") && el.props.label === label)!;
  /** A fresh panel on `os` with the composer open on Beta; the panel at `frame`. */
  function openOnBeta(os: "android" | "ios", frame: { y: number; height: number }, windowShift = 0) {
    device.os = os;
    device.windowShift = windowShift;
    current = snapshotOf(document, []);
    rowOf(render(true), "Beta").tap();
    const tree = render(true);
    placePanel(tree, frame);
    return tree;
  }
  // Android edge to edge: a 24-high status bar, the panel from 56 to 800 on screen; measureInWindow
  // counts from below the status bar, so it gives 32 to 776. The keyboard covers 500 to 800.
  const EDGE_PANEL = { y: 56, height: 744 };
  const ANDROID_KEYBOARD = { screenY: 500, height: 300 };

  describe("Android: opening the composer raises it above the keyboard", () => {
    it("window not resized (edge to edge, adjustNothing): the panel is padded by exactly what the keyboard covers", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const tree = render(true);
      expect(inset(tree)).toBe(300);
      expect(composer(tree)!.props.autoFocus).toBe(true);
    });

    it("edge to edge with the status bar hidden: measureInWindow counts from the screen's top, and the padding is still exactly the cover, no gap", () => {
      // The phone check of 1e3bcc1: a hidden status bar leaves the visible frame at the screen's top,
      // while StatusBar.currentHeight still reports the camera cutout; adding it left a band that high.
      openOnBeta("android", EDGE_PANEL, 0);
      device.statusBarHeight = 24;
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(300);
    });

    it.each([0, 24, 48])(
      "measureInWindow %i higher than the panel's place on screen (the status bar it leaves out): the padding is the same exact cover",
      (shift) => {
        openOnBeta("android", EDGE_PANEL, shift);
        fire("keyboardDidShow", ANDROID_KEYBOARD);
        expect(inset(render(true))).toBe(300);
      },
    );

    it("a window below the status bar (not edge to edge), resized for the keyboard: no padding", () => {
      // The root view starts at 24 on screen; the resized panel runs from 56 to 500 on screen, so 32 to
      // 476 from the root's top, and measureInWindow gives the same.
      const tree = openOnBeta("android", { y: 32, height: 744 }, 0);
      layoutPanel(tree);
      fire("keyboardDidShow", ANDROID_KEYBOARD, false);
      placePanel(tree, { y: 32, height: 444 });
      layoutPanel(tree);
      settle();
      expect(inset(render(true))).toBe(0);
    });

    it("the show event before the panel was ever measured: the padding comes with the panel's first layout", () => {
      device.os = "android";
      device.windowShift = 24;
      current = snapshotOf(document, []);
      rowOf(render(true), "Beta").tap();
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      let tree = render(true);
      expect(inset(tree)).toBe(0);
      placePanel(tree, EDGE_PANEL);
      layoutPanel(tree);
      tree = render(true);
      expect(inset(tree)).toBe(300);
    });

    it("a host bar under the panel: only the part of the panel the keyboard covers counts", () => {
      // The panel ends at 744 on screen, a 56-high host bar below it.
      openOnBeta("android", { y: 56, height: 688 }, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(244);
    });

    it.each([
      ["the resize's layout first, then the show event", true],
      ["the show event first, then the resize's layout", false],
    ])("window resized for the keyboard (adjustResize), %s: no padding is added on top", (_order, layoutFirst) => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      layoutPanel(tree);
      const resized = () => {
        // The window now ends at the keyboard's top: the panel runs from 56 to 500 on screen.
        placePanel(tree, { y: 56, height: 444 });
        layoutPanel(tree);
      };
      if (layoutFirst) resized();
      // Before the frame after the event, the panel's last measure dates from before the keyboard.
      fire("keyboardDidShow", ANDROID_KEYBOARD, false);
      expect(inset(render(true))).toBe(0);
      if (!layoutFirst) {
        resized();
        expect(inset(render(true))).toBe(0);
      }
      settle();
      expect(inset(render(true))).toBe(0);
    });

    it("window resized, its layout reaching the panel only after the next frame: no render is padded", () => {
      // The frame after the show event still measures the old panel (Fabric reads the shadow tree, which
      // the resize has not reached yet); only the panel's own layout says the window settled.
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      layoutPanel(tree);
      expect(inset(render(true))).toBe(0);
      fire("keyboardDidShow", ANDROID_KEYBOARD, false);
      expect(inset(render(true))).toBe(0);
      nextFrame();
      expect(inset(render(true))).toBe(0);
      placePanel(tree, { y: 56, height: 444 });
      layoutPanel(tree);
      expect(inset(render(true))).toBe(0);
      settle();
      expect(inset(render(true))).toBe(0);
    });

    it("window not resized: with no layout of the panel, the padding comes after the short wait for one", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      layoutPanel(tree);
      fire("keyboardDidShow", ANDROID_KEYBOARD, false);
      nextFrame();
      vi.advanceTimersByTime(SETTLE_MS - 1);
      expect(inset(render(true))).toBe(0);
      vi.advanceTimersByTime(1);
      expect(inset(render(true))).toBe(300);
    });

    it("window panned for the keyboard (adjustPan): measured after the pan, the panel ends at the keyboard; nothing is added", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      layoutPanel(tree);
      fire("keyboardDidShow", ANDROID_KEYBOARD, false);
      // The pan lifts the whole window by the keyboard's height; no layout event comes with it.
      placePanel(tree, { y: 56 - 300, height: 744 });
      settle();
      expect(inset(render(true))).toBe(0);
    });

    it("a panel laid out with the keyboard already up (it never heard the show event) reads the keyboard React Native last announced", () => {
      device.os = "android";
      device.windowShift = 24;
      device.shown = { endCoordinates: { screenX: 0, width: 390, ...ANDROID_KEYBOARD } };
      current = snapshotOf(document, []);
      rowOf(render(true), "Beta").tap();
      let tree = render(true);
      placePanel(tree, EDGE_PANEL);
      layoutPanel(tree);
      tree = render(true);
      expect(inset(tree)).toBe(300);
    });

    it("a keyboard raised while no composer is open moves nothing; a composer opened then rises at once", () => {
      device.os = "android";
      device.windowShift = 24;
      current = snapshotOf(document, []);
      let tree = render(true);
      placePanel(tree, EDGE_PANEL);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      tree = render(true);
      expect(inset(tree)).toBe(0);
      expect(composer(tree)).toBeNull();
      rowOf(tree, "Beta").tap();
      tree = render(true);
      expect(inset(tree)).toBe(300);
    });

    it("the same show event again (a focus change, a layout pass) changes nothing", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const first = render(true);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const again = render(true);
      expect(again.props.style).toEqual(first.props.style);
    });

    it("no keyboard event at all (autoFocus raised none): the panel and comment field are as they were, the body autofocused", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      expect(tree.props.style).toEqual({ flex: 1, backgroundColor: "#000000" });
      expect(composer(tree)!.props.autoFocus).toBe(true);
      expect((composer(tree)!.props.style as object[])[1]).toEqual({ minHeight: 84 });
    });

    it("a table passage (row picker, a taller composer) rises the same", () => {
      device.os = "android";
      device.windowShift = 24;
      current = snapshotOf("| Region | Owner |\n| --- | --- |\n| West | Lin |\n", []);
      rowOf(render(true), "West").tap();
      const tree = render(true);
      expect(all(tree).some((el) => named(el, "RowPicker"))).toBe(true);
      placePanel(tree, EDGE_PANEL);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(300);
    });
  });

  describe("a long comment, or the Quote or as field, stays above the keyboard", () => {
    it("with the keyboard up the comment field stops growing at 160 and scrolls inside; Quote keeps its own 160", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const tree = render(true);
      expect(styleOf(field(tree, "body"))).toMatchObject({ minHeight: 84, maxHeight: 160 });
      expect(styleOf(field(tree, "quote"))).toMatchObject({ maxHeight: 160 });
      expect(field(tree, "body").props.multiline).toBe(true);
    });

    it("a composer taller than the room above the keyboard shrinks to it and scrolls: every field and button stays reachable", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const tree = render(true);
      const outer = all(tree).find((el) => el !== tree && el.type === "View" && all(el).includes(composer(tree)!))!;
      expect(outer.props.style).toMatchObject({ flexShrink: 1 });
      const scrolls = all(tree).filter((el) => el.type === "ScrollView");
      expect(scrolls).toHaveLength(2);
      const fields = scrolls[1];
      expect(fields.props.keyboardShouldPersistTaps).toBe("handled");
      expect(fields.props.style).toMatchObject({ flexGrow: 0, flexShrink: 1 });
      const inside = all(fields);
      for (const label of ["quote", "body", "as"]) expect(inside).toContain(field(tree, label));
      expect(inside).toContain(button(tree, "Send"));
      expect(inside).toContain(button(tree, "Cancel"));
    });

    it("a long paste in the comment, and a quote long enough to bring its warning line, keep the padding", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      type(render(true), Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"));
      let tree = render(true);
      (field(tree, "quote").props.onChangeText as (text: string) => void)("x".repeat(MAX_QUOTE_LENGTH + 1));
      tree = render(true);
      expect(all(tree).some((el) => el.type === "Text" && el.props.children === QUOTE_TOO_LONG)).toBe(true);
      expect(inset(tree)).toBe(300);
    });

    it("the body focused, then the composer shrinks for the keyboard (a long Quote above it, landscape): the body scrolls into view", () => {
      // A table passage with a long Quote: the composer's fields are 420 high, the body at 300 to 384.
      device.os = "ios";
      device.screen = { width: 844, height: 390 };
      current = snapshotOf("| Region | Owner |\n| --- | --- |\n| West | Lin |\n", []);
      rowOf(render(true), "West").tap();
      let tree = render(true);
      placePanel(tree, { y: 0, height: 390 });
      const fieldsView = () => all(render(true)).filter((el) => el.type === "ScrollView")[1];
      const scrollTo = vi.fn();
      (fieldsView().props.ref as { current: unknown }).current = { scrollTo };
      const layout = (el: El, y: number, height: number) =>
        (el.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y, width: 390, height } } });
      tree = render(true);
      layout(field(tree, "quote"), 40, 160);
      layout(field(tree, "body"), 300, 84);
      // Before the keyboard the composer shows all its fields; the body autofocuses there.
      layout(fieldsView(), 420, 0);
      (field(render(true), "body").props.onFocus as () => void)();
      expect(scrollTo).not.toHaveBeenCalled();
      // The keyboard comes up: the panel is padded and the composer shrinks to 120.
      fire("keyboardWillShow", { screenY: 228, height: 162 });
      expect(inset(render(true))).toBe(162);
      layout(fieldsView(), 0, 120);
      expect(scrollTo).toHaveBeenCalledTimes(1);
      const { y } = scrollTo.mock.calls[0][0] as { y: number };
      expect(y).toBeLessThanOrEqual(300);
      expect(y + 120).toBeGreaterThanOrEqual(384);
      // Scrolled there, the composer settling again at the same height moves nothing more.
      layout(fieldsView(), 0, 120);
      expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it("focusing the Quote, scrolled out of the composer's view above, scrolls back up to it", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      let tree = render(true);
      const fieldsView = () => all(render(true)).filter((el) => el.type === "ScrollView")[1];
      const scrollTo = vi.fn();
      (fieldsView().props.ref as { current: unknown }).current = { scrollTo };
      const layout = (el: El, y: number, height: number) =>
        (el.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y, width: 390, height } } });
      tree = render(true);
      layout(field(tree, "quote"), 20, 160);
      layout(fieldsView(), 0, 100);
      (fieldsView().props.onScroll as (e: unknown) => void)({ nativeEvent: { contentOffset: { y: 250 } } });
      (field(render(true), "quote").props.onFocus as () => void)();
      expect(scrollTo).toHaveBeenCalledWith({ y: 20, animated: true });
    });

    it("moving to the Quote or as field: Android repeats the same show event, nothing moves", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(300);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(300);
    });

    it("the keyboard grows by a suggestion bar on a field change (iOS frame change): the composer rises with it", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      fire("keyboardWillShow", { screenY: 500, height: 300 });
      expect(inset(render(true))).toBe(300);
      fire("keyboardWillChangeFrame", { screenY: 456, height: 344 });
      expect(inset(render(true))).toBe(344);
    });
  });

  describe("the selected passage is revealed in the room left above the composer", () => {
    it("the keyboard opens: the ScrollView's new height reruns the reveal and brings the passage into the smaller view", () => {
      const betaAt = { y: 300, height: 80 };
      let tree = openOnBeta("android", EDGE_PANEL, 24);
      const { scrollTo, layoutScroll } = attach(tree, betaAt);
      expect(scrollTo).not.toHaveBeenCalled();
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      tree = render(true);
      expect(scrollTo).not.toHaveBeenCalled();
      layoutScroll(400 - inset(tree));
      const y = revealOffset({ blockY: 300, blockHeight: 80, viewportHeight: 100, offset: 0, margin: SPACE.lg });
      expect(y).not.toBeNull();
      expect(scrollTo).toHaveBeenCalledWith({ y, animated: true });
    });

    it("a passage still fully visible above the keyboard does not move", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      const { scrollTo, layoutScroll } = attach(tree, { y: 20, height: 40 });
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      layoutScroll(400 - inset(render(true)));
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("the keyboard closes: the view grows back and a passage in view does not move", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      const { scrollTo, layoutScroll } = attach(tree, { y: 300, height: 80 });
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      layoutScroll(400 - inset(render(true)));
      scrollTo.mockClear();
      fire("keyboardDidHide");
      expect(inset(render(true))).toBe(0);
      layoutScroll(400);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("keyboard and composer leave no room at all: nothing scrolls", () => {
      const tree = openOnBeta("android", EDGE_PANEL, 24);
      const { scrollTo, layoutScroll } = attach(tree, { y: 300, height: 80 });
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      render(true);
      layoutScroll(0);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  describe("the keyboard closes, the composer and panel return to full height with no gap", () => {
    it("Back closes only the keyboard: the composer stays open and drops to the panel's bottom", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      expect(inset(render(true))).toBe(300);
      fire("keyboardDidHide");
      const tree = render(true);
      expect(inset(tree)).toBe(0);
      expect(composer(tree)).not.toBeNull();
    });

    it("Back with a keyboard that was up before the composer opened: the padding drops at once", () => {
      device.os = "android";
      device.windowShift = 24;
      current = snapshotOf(document, []);
      let tree = render(true);
      placePanel(tree, EDGE_PANEL);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      rowOf(render(true), "Beta").tap();
      tree = render(true);
      expect(inset(tree)).toBe(300);
      fire("keyboardDidHide", undefined, false);
      tree = render(true);
      expect(inset(tree)).toBe(0);
      expect(composer(tree)).not.toBeNull();
    });

    it("Back on a composer reopened after one closed with the keyboard staying up: the padding drops at once", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      (button(render(true), "Cancel").props.onPress as () => void)();
      render(true);
      // No hide comes for the closed composer: the keyboard stayed up.
      vi.advanceTimersByTime(LATE_HIDE_MS);
      rowOf(render(true), "Alpha").tap();
      expect(inset(render(true))).toBe(300);
      fire("keyboardDidHide", undefined, false);
      expect(inset(render(true))).toBe(0);
    });

    it.each([
      ["with no hide event after it", false],
      ["with the hide event after it", true],
    ])("Cancel %s: no padding is left under the Commenting as bar", (_name, hideAfter) => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      (button(render(true), "Cancel").props.onPress as () => void)();
      let tree = render(true);
      expect(composer(tree)).toBeNull();
      expect(inset(tree)).toBe(0);
      if (hideAfter) fire("keyboardDidHide");
      tree = render(true);
      expect(inset(tree)).toBe(0);
    });

    it("Send succeeds: the composer closes and the padding goes with it", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      type(render(true), "draft on beta");
      render(true);
      mutation.onSuccess({ as: "Lin" }, { key: rowOf(render(true), "Beta").key, quote: "Beta is here." });
      const tree = render(true);
      expect(composer(tree)).toBeNull();
      expect(inset(tree)).toBe(0);
    });

    it("the Comments tab closes the composer with no padding left", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      fire("keyboardDidShow", ANDROID_KEYBOARD);
      const tabs = all(render(true)).find((el) => named(el, "Segmented"))!;
      (tabs.props.onChange as (v: string) => void)("comments");
      expect(inset(render(true))).toBe(0);
    });

    describe("closed and quickly reopened on another passage, then the first keyboard's late hide", () => {
      const reopen = () => {
        openOnBeta("android", EDGE_PANEL, 24);
        fire("keyboardDidShow", ANDROID_KEYBOARD);
        (button(render(true), "Cancel").props.onPress as () => void)();
        rowOf(render(true), "Alpha").tap();
        expect(inset(render(true))).toBe(300);
        fire("keyboardDidHide");
      };

      it("the reopened composer's keyboard comes back: the padding is kept throughout", () => {
        reopen();
        expect(inset(render(true))).toBe(300);
        fire("keyboardDidShow", ANDROID_KEYBOARD);
        expect(inset(render(true))).toBe(300);
      });

      it("no keyboard comes back: the hide applies a moment later", () => {
        reopen();
        expect(inset(render(true))).toBe(300);
        vi.advanceTimersByTime(LATE_HIDE_MS);
        expect(inset(render(true))).toBe(0);
      });
    });

    it("the panel going away removes every keyboard listener it added", () => {
      openOnBeta("android", EDGE_PANEL, 24);
      const added = [...device.listeners.values()].reduce((n, set) => n + set.size, 0);
      expect(added).toBe(2);
      for (const slot of slots) {
        const cleanup = (slot as EffectSlot | undefined)?.cleanup;
        if (typeof cleanup === "function") cleanup();
      }
      expect(device.removed).toBe(added);
      expect([...device.listeners.values()].every((set) => set.size === 0)).toBe(true);
    });
  });

  describe("iOS: the same, from the events iOS sends", () => {
    it("measures the panel in its window, as before (iOS's window is the screen)", () => {
      device.os = "ios";
      current = snapshotOf(document, []);
      rowOf(render(true), "Beta").tap();
      const tree = render(true);
      // Only measureInWindow: a call to measure would throw.
      (tree.props.ref as { current: unknown }).current = {
        measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) => done(0, 0, 390, 766),
      };
      fire("keyboardWillShow", { screenY: 466, height: 334 });
      expect(inset(render(true))).toBe(300);
    });

    it("listens to the will-show, frame-change and will-hide events, which come as the keyboard starts to move", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      expect([...device.listeners.keys()].sort()).toEqual(["keyboardWillChangeFrame", "keyboardWillHide", "keyboardWillShow"]);
    });

    it("the keyboard covers the home-indicator area too: only the part over the panel counts", () => {
      // The panel ends at 766, above a 34-high home indicator; the keyboard covers 464 to 800.
      openOnBeta("ios", { y: 0, height: 766 });
      fire("keyboardWillShow", { screenY: 464, height: 336 });
      expect(inset(render(true))).toBe(302);
      fire("keyboardWillHide", { screenY: 800, height: 336 });
      expect(inset(render(true))).toBe(0);
    });

    it("a hardware keyboard's shortcut bar lifts the composer only by that bar", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      fire("keyboardWillShow", { screenY: 745, height: 55 });
      expect(inset(render(true))).toBe(55);
    });

    it("a floating keyboard, its frame stopping short of the screen's bottom, covers no strip of the panel: no padding", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      fire("keyboardWillShow", { screenY: 464, height: 336 });
      expect(inset(render(true))).toBe(336);
      fire("keyboardWillChangeFrame", { screenY: 520, height: 160 });
      expect(inset(render(true))).toBe(0);
    });

    it("a frame change to off screen (the keyboard leaving) leaves no padding, and the comment field grows again", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      fire("keyboardWillShow", { screenY: 464, height: 336 });
      expect(styleOf(field(render(true), "body"))).toMatchObject({ maxHeight: 160 });
      fire("keyboardWillChangeFrame", { screenY: 800, height: 336 });
      const tree = render(true);
      expect(inset(tree)).toBe(0);
      expect(styleOf(field(tree, "body"))).not.toHaveProperty("maxHeight");
    });

    it("a panel mounted with the keyboard already up (it heard no will-event) starts from the keyboard React Native last announced", () => {
      device.os = "ios";
      device.shown = { endCoordinates: { screenX: 0, width: 390, screenY: 464, height: 336 } };
      current = snapshotOf(document, []);
      rowOf(render(true), "Beta").tap();
      let tree = render(true);
      placePanel(tree, { y: 0, height: 800 });
      layoutPanel(tree);
      tree = render(true);
      expect(inset(tree)).toBe(336);
      // A will-event after that is the newer word.
      fire("keyboardWillChangeFrame", { screenY: 420, height: 380 });
      expect(inset(render(true))).toBe(380);
    });

    it("Cancel and Send close it with no padding left, as on Android", () => {
      openOnBeta("ios", { y: 0, height: 800 });
      fire("keyboardWillShow", { screenY: 464, height: 336 });
      (button(render(true), "Cancel").props.onPress as () => void)();
      expect(inset(render(true))).toBe(0);
      rowOf(render(true), "Beta").tap();
      expect(inset(render(true))).toBe(336);
      type(render(true), "draft on beta");
      mutation.onSuccess({ as: "Lin" }, { key: rowOf(render(true), "Beta").key, quote: "Beta is here." });
      expect(inset(render(true))).toBe(0);
    });
  });

  describe("desktop and wide web do not change", () => {
    it.each([
      ["a wide window", false],
      ["a narrow window", true],
    ])("on the web (%s) nothing listens, the panel is not measured, and the comment field grows as before", (_name, compact) => {
      current = snapshotOf(document, []);
      rowOf(render(compact), "Beta").tap();
      const tree = render(compact);
      expect(device.listeners.size).toBe(0);
      expect(tree.props.ref).toBeUndefined();
      expect(tree.props.onLayout).toBeUndefined();
      expect(tree.props.style).toEqual({ flex: 1, backgroundColor: "#000000" });
      expect(styleOf(field(tree, "body"))).toMatchObject({ minHeight: 84 });
      expect(styleOf(field(tree, "body"))).not.toHaveProperty("maxHeight");
      expect(all(tree).filter((el) => el.type === "ScrollView")).toHaveLength(1);
      expect(composer(tree)!.props.autoFocus).toBe(true);
    });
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

describe("a new version while the panel is open", () => {
  const notice = (tree: El) => all(tree).find((el) => named(el, "NoticeBar"));
  const v2 = (document: string): ReviewSnapshot => ({ ...snapshotOf(document, []), version: 2, briefingId: "brf_demo_2" });

  it("with nothing unsent it swaps in at once and says it updated", () => {
    current = snapshotOf("Alpha is here.\n\nBeta is here.\n", []);
    render();
    current = v2("Alpha is here.\n\nBeta changed.\n");
    const tree = render();
    expect(rowOf(tree, "Beta changed.")).toBeDefined();
    // It says so, and offers nothing to press.
    expect(notice(tree)).toBeDefined();
    expect(notice(tree)?.props.onAction).toBeUndefined();
  });

  it("with an unsent comment it keeps the version and the draft, and swaps in when pressed", () => {
    current = snapshotOf("Alpha is here.\n\nBeta is here.\n", []);
    rowOf(render(), "Beta").tap();
    type(render(), "draft on beta");
    current = v2("Alpha is here.\n\nBeta is here.\n\nGamma is new.\n");
    const held = render();
    expect(() => rowOf(held, "Gamma")).toThrow();
    expect(composer(held)!.props.value).toBe("draft on beta");
    expect(typeof notice(held)?.props.onAction).toBe("function");
    (notice(held)!.props.onAction as () => void)();
    const swapped = render();
    expect(rowOf(swapped, "Gamma")).toBeDefined();
    expect(composer(swapped)!.props.value).toBe("draft on beta");
    expect(notice(swapped)).toBeUndefined();
  });
});
