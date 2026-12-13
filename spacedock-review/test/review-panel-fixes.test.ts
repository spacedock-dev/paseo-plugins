// Every passage shows its comments under it, selected or not. ReviewPanel is called as a plain
// function with React's state, refs and effect dependencies kept between calls in hook order, as React
// keeps them, so a test can tap a bubble, type a draft, refresh the snapshot and render again; after
// each render the effects whose dependencies changed run, as React runs them after a commit. No
// renderer is involved: the tests read the element tree the panel returns, and stand in for the
// native views a ref would hold. Every name, link and comment here is demo data.
import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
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
  useTabState: () => [{ history: links, shared: false, seen: 0 }, vi.fn()],
  useWorkspaceLayout: (_id: string, select?: (state: unknown) => unknown) =>
    select ? select({ focusedTabId: shownTab, panes: panes.map((activeTabId) => ({ activeTabId })), tabs: [] }) : { get: () => ({ panes: [], tabs: [] }), open: vi.fn(), focus: vi.fn() },
}));
let shownTab = "t1";
let panes: string[] = [];
let links: string[] = [];
let freshKey: string[] = [];
let freshEnabled = true;
let current: ReviewSnapshot | undefined;
let stamp = 8_000_000_000_000;
let cached: { cached: boolean; snapshot: ReviewSnapshot | null; identity?: string | null } | undefined;
let fetchError: Error | null;
let fetching: boolean;
let interval: number | false | undefined;
let sendPending = false;
let storedPending = false;
const retry = vi.fn();
const remove = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => {
    return { mutate: () => { sendPending = true; }, reset: vi.fn(), isPending: sendPending, isError: false };
  },
  useQuery: (options: { queryKey: string[]; refetchInterval?: number | false; enabled?: boolean }) => {
    if (options.queryKey[0] === "spacedock-review-stored") return { data: cached, dataUpdatedAt: stamp, isPending: storedPending };
    freshKey = options.queryKey;
    freshEnabled = options.enabled !== false;
    interval = options.refetchInterval;
    return { data: current, isPending: fetching && !current, isError: Boolean(fetchError), error: fetchError, isFetching: fetching, dataUpdatedAt: stamp, refetch: retry };
  },
  useQueryClient: () => ({ removeQueries: remove, invalidateQueries: vi.fn(), isFetching: () => 0, getQueryState: () => undefined }),
}));
beforeEach(() => {
  shownTab = "t1";
  panes = [];
  links = [SHARE_URL];
  storedPending = false;
  stamp = 8_000_000_000_000;
  current = undefined;
  cached = undefined;
  fetchError = null;
  fetching = false;
  sendPending = false;
  retry.mockClear();
  remove.mockClear();
});

const SHARE_URL = "https://review.example.test/r/demo";
const { ReviewPanel } = await import("../client/review-panel");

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

const notice = (tree: El) => all(tree).find((node) => named(node, "NoticeBar"));
const monday = "Ship on Monday";
const friday = "Ship on Friday";
const next = (document: string) => ({ ...snapshotOf(document, []), version: 2, briefingId: "briefing:open-v2" });


const draftOf = (tree: El) => composer(tree)?.props.value;

it("polls only while its tab is shown, and looks again when the tab comes back", () => {
  current = snapshotOf(monday, []);
  render();
  expect(interval).toBe(60_000);
  shownTab = "other";
  render();
  expect(interval).toBe(false);
  expect(retry).not.toHaveBeenCalled();
  shownTab = "t1";
  render();
  expect(interval).toBe(60_000);
  expect(retry).toHaveBeenCalledOnce();
});

it("Show with the passage gone keeps the draft and selects nothing", () => {
  current = snapshotOf("Intro\n\n" + monday, []);
  rowOf(render(), monday).tap();
  type(render(), "Check this date");
  current = next("Intro");
  (notice(render())?.props.onAction as () => void)();
  render();
  const changed = render();
  expect(rows(changed).some((row) => row.selected)).toBe(false);
  // The kept draft is announced, with a way to take it out.
  expect(typeof notice(changed)?.props.onAction).toBe("function");
  // Picking a passage continues the same draft.
  rowOf(changed, "Intro").tap();
  expect(draftOf(render())).toBe("Check this date");
});

it("Show does not select an unrelated passage that took the old position", () => {
  current = snapshotOf("Intro\n\n" + monday, []);
  rowOf(render(), monday).tap();
  type(render(), "Check this date");
  current = next("Intro\n\n" + friday + "\n\n" + monday);
  (notice(render())?.props.onAction as () => void)();
  render();
  const changed = render();
  expect(rowOf(changed, friday).selected).toBe(false);
  expect(rowOf(changed, monday).selected).toBe(true);
  expect(draftOf(changed)).toBe("Check this date");
});

it("data held by the client from before this open never paints", () => {
  cached = { cached: false, snapshot: null };
  current = { ...snapshotOf(monday, [{ body: "Earlier account's comment", quote: monday }]), publisherAccess: true, commentSource: "publisher" };
  stamp = 1;
  fetching = true;
  expect(rows(render()).length).toBe(0);
});

it("a refusal keeps the document hidden when a later refresh fails for another reason", async () => {
  const { linkRefusalIn, refusalMessage } = await import("../shared/review");
  current = snapshotOf(monday, []);
  expect(rows(render()).length).toBe(1);
  stamp += 1;
  fetchError = new Error(refusalMessage(linkRefusalIn(410, JSON.stringify({ error: "briefing has expired" }))!));
  expect(rows(render()).length).toBe(0);
  render();
  fetchError = new Error("Synthetic transient error");
  expect(rows(render()).length).toBe(0);
});

it("a same-version read with a part missing does not drop the comments shown", () => {
  current = snapshotOf(monday, [{ body: "C1", quote: monday }]);
  expect(bodies(rowOf(render(), monday))).toEqual(["C1"]);
  current = { ...snapshotOf(monday, []), partial: true };
  expect(bodies(rowOf(render(), monday))).toEqual(["C1"]);
});

it("a version held for an unsent draft is shown, with the draft, by Show", () => {
  current = snapshotOf(monday, []);
  rowOf(render(), monday).tap();
  type(render(), "Check this date");
  current = next(monday);
  const held = render();
  expect(typeof notice(held)?.props.onAction).toBe("function");
  expect(draftOf(held)).toBe("Check this date");
});

it("polls while its tab is the selected tab of a visible pane that does not have focus", () => {
  current = snapshotOf(monday, []);
  shownTab = "t2";
  panes = ["t1", "t2"];
  render();
  expect(interval).toBe(60_000);
  panes = ["t3", "t2"];
  render();
  expect(interval).toBe(false);
});

it("a refusal given for one link does not hide another link's stored document", async () => {
  const { linkRefusalIn, refusalMessage } = await import("../shared/review");
  current = snapshotOf(monday, []);
  expect(rows(render()).length).toBe(1);
  stamp += 10;
  fetchError = new Error(refusalMessage(linkRefusalIn(410, JSON.stringify({ code: "ROOM_EXPIRED" }))!));
  expect(rows(render()).length).toBe(0);
  stamp += 10;
  const other = `${SHARE_URL}-second`;
  links = [SHARE_URL, other];
  fetchError = null;
  current = undefined;
  cached = { cached: true, snapshot: { ...snapshotOf(friday, []), shareUrl: other } };
  fetching = true;
  expect(rows(render()).map((row) => row.source)).toContain(friday);
});

it("the fresh read is keyed by the link and by who reads it, and waits for the stored read to say who", () => {
  storedPending = true;
  render();
  expect(freshEnabled).toBe(false);
  storedPending = false;
  cached = { cached: false, snapshot: null, identity: "account-a" };
  render();
  const keyA = freshKey;
  expect(freshEnabled).toBe(true);
  cached = { cached: false, snapshot: null, identity: "account-b" };
  render();
  expect(freshKey).not.toEqual(keyA);
  expect(freshKey).toContain(SHARE_URL);
  expect(keyA).toContain("account-a");
});

it("a read that lost the publisher's access replaces the comments it allowed", () => {
  const shown = { ...snapshotOf(monday, [{ body: "Publisher-only comment", quote: monday }]), publisherAccess: true, commentSource: "publisher" as const };
  current = shown;
  expect(bodies(rowOf(render(), monday))).toEqual(["Publisher-only comment"]);
  stamp += 10;
  current = { ...snapshotOf(monday, []), publisherAccess: false, commentSource: "session" as const, partial: true, fetchedAt: "2099-01-01T00:00:00.000Z" };
  stamp += 10;
  expect(bodies(rowOf(render(), monday))).toEqual([]);
});
