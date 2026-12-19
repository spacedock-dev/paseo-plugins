// Images in the Review panel's document, case by case (fixtures/panel-images.ts). ReviewPanel and the
// components it names are called as plain functions, with React's state kept between calls per
// component, so a test can press an image and render again. No renderer is involved: the tests read the
// element tree. Every picture, name, link and comment here is demo data.
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewComment, ReviewImage, ReviewSnapshot } from "../shared/review";
import { ANIMATED, CHART, EXTERNAL_HOST, EXTERNAL_URL, FIXTURES, PHOTO, TALL, UPLOADED } from "./fixtures/panel-images";

/** Hook state by component instance (its place in the tree) and hook order. */
let slots = new Map<string, unknown>();
let scope = "panel";
let cursor = 0;
const slot = <T,>(initial: T): [string, T] => {
  const key = `${scope}#${cursor++}`;
  if (!slots.has(key)) slots.set(key, initial);
  return [key, slots.get(key) as T];
};
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <T,>(fn: T) => fn,
  useEffect: () => {},
  useMemo: <T,>(make: () => T) => make(),
  useRef: <T,>(current: T) => slot({ current })[1],
  useState: <T,>(initial: T) => {
    const [key, value] = slot(initial);
    return [value, (next: T | ((now: T) => T)) => slots.set(key, typeof next === "function" ? (next as (now: T) => T)(slots.get(key) as T) : next)];
  },
  useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
const getSize = vi.fn<(uri: string, ok: (width: number, height: number) => void, fail: () => void) => void>();
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => {} }) }, Image: Object.assign(() => null, { getSize }), Platform: { OS: "web" }, Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(),
  Icon: "Icon",
  Loading: "Loading",
  Markdown: "Markdown",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
const SHARE_URL = "https://review.example.test/r/demo";
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: vi.fn(),
  useRpc: () => vi.fn(),
  useSubscription: vi.fn(),
  useTabState: () => [{ history: [SHARE_URL], shared: false, seen: 0 }, vi.fn()],
  useWorkspaceLayout: () => ({ get: () => ({ panes: [], tabs: [] }), open: vi.fn(), focus: vi.fn() }),
}));
let current: ReviewSnapshot;
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false }),
  useQuery: (options: { queryKey: string[] }) => options.queryKey[0] === "spacedock-review-stored" ? { data: { document: null, identity: null }, dataUpdatedAt: 8_000_000_000_000, isPending: false } : ({ data: current, isPending: false, isError: false, isFetching: false, dataUpdatedAt: 8_000_000_000_000, refetch: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), isFetching: () => 0, getQueryState: () => undefined }),
}));

const { ReviewPanel } = await import("../client/review-panel");
const { Image } = await import("react-native");
const { blockText, defaultQuote, splitBlocks } = await import("../client/blocks");

const theme = { colors: new Proxy({}, { get: () => "#000000" }) };

function open(document: string, images: ReviewImage[] | null = UPLOADED, comments: Partial<ReviewComment>[] = []) {
  current = {
    shareUrl: SHARE_URL,
    briefingId: "brf_demo",
    version: 1,
    question: "Demo question",
    publishedAt: null,
    artifactSha256: null,
    documentName: "demo.md",
    mediaType: "text/markdown",
    document,
    ...(images ? { images } : {}),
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
/** The components of the document's images, called so the tree shows what they draw. */
const EXPANDED = ["ImageBlock", "DocImage", "UploadedImage", "ExternalImage", "Picture", "ImageBox", "ImageZoom", "Button"];

/** Every element under `node`, depth first; the image components are called, each with its own state. */
function all(node: ReactNode, path = "panel"): El[] {
  if (Array.isArray(node)) return node.flatMap((child, i) => all(child, `${path}/${isEl(child) && child.key !== null ? child.key : i}`));
  if (!isEl(node)) return [];
  if (typeof node.type === "function" && EXPANDED.includes(node.type.name)) {
    const here = `${path}/${node.type.name}`;
    const [outerScope, outerCursor] = [scope, cursor];
    [scope, cursor] = [here, 0];
    const drawn = (node.type as (props: unknown) => ReactNode)(node.props);
    [scope, cursor] = [outerScope, outerCursor];
    return [node, ...all(drawn, here)];
  }
  return [node, ...all(node.props.children, path)];
}

/** One render of the panel, as React renders it after its state changed. */
function render(): El[] {
  [scope, cursor] = ["panel", 0];
  return all(ReviewPanel({ theme, layout: { compact: false }, workspaceId: "w1", tab: { id: "t1" } } as never) as El);
}

const press = (el: El) => (el.props.onPress as () => void)();
const pictures = (tree: El[]) => tree.filter((el) => el.type === Image);
const uriOf = (el: El) => (el.props.source as { uri: string }).uri;
const texts = (tree: El[]) => tree.filter((el) => el.type === "Text").map((el) => [el.props.children].flat().join(""));
const markdown = (tree: El[]) => tree.filter((el) => el.type === "Markdown").map((el) => String(el.props.children));
const boxes = (tree: El[]) => tree.filter((el) => named(el, "ImageBox")).map((el) => String(el.props.label));
/** The pressable frame of each drawn image in the document. */
const frames = (tree: El[]) => tree.filter((el) => el.type === "Pressable" && el.props.accessibilityRole === "imagebutton");
/** What the document shows, top to bottom: text runs, drawn images and boxes. */
const flow = (tree: El[]) =>
  tree.flatMap((el) =>
    el.type === "Markdown" ? [String(el.props.children)] : el.type === Image ? [`<${el.props.accessibilityLabel}>`] : named(el, "ImageBox") ? [`[${el.props.label}]`] : [],
  );

beforeEach(() => {
  slots = new Map();
  getSize.mockReset();
});

describe("C1: an uploaded image is drawn from its bytes", () => {
  it("draws a PNG and a JPEG at their own shape, at most their own width and never wider than the column", () => {
    open(FIXTURES.c1);
    const tree = render();
    expect(pictures(tree).map(uriOf)).toEqual([
      `data:image/png;base64,${CHART.bytes}`,
      `data:image/jpeg;base64,${PHOTO.bytes}`,
      `data:image/png;base64,${TALL.bytes}`,
    ]);
    expect(frames(tree).map((el) => el.props.style)).toEqual([
      { width: "100%", maxWidth: 640, aspectRatio: 2 },
      { width: "100%", maxWidth: 1, aspectRatio: 1 },
      { width: "100%", maxWidth: 1600, aspectRatio: 1600 / 2400 },
    ]);
    for (const picture of pictures(tree)) {
      expect(picture.props).toMatchObject({ resizeMode: "contain", style: { width: "100%", height: "100%" } });
    }
    expect(pictures(tree).map((el) => el.props.accessibilityLabel)).toEqual(["Weekly chart", "Team photo", "Tall poster"]);
    expect(boxes(tree)).toEqual([]);
    expect(getSize).not.toHaveBeenCalled();
  });

  it("a snapshot with no image list draws none and still shows the document", () => {
    open(FIXTURES.c1, null);
    const tree = render();
    expect(pictures(tree)).toEqual([]);
    expect(boxes(tree)).toEqual(["image · Weekly chart", "image · Team photo", "image · Tall poster"]);
  });
});

describe("C2: an image in the line of text keeps its order with the text", () => {
  it("draws the text before, the image, then the text after, each text run as Markdown", () => {
    open(FIXTURES.c2);
    const tree = render();
    expect(flow(tree)).toEqual([
      "Sales rose in **March**",
      "<Weekly chart>",
      "and then held, see the [notes](https://notes.example.test).",
    ]);
  });

  it("a passage with no image goes to Markdown whole, as before", () => {
    open("Plain **text** with a [link](https://notes.example.test).\n\n| a | b |\n| - | - |\n| ![x](images/chart.png) | 2 |\n\n```md\n![x](images/chart.png)\n```\n");
    const tree = render();
    expect(tree.some((el) => named(el, "ImageBlock"))).toBe(false);
    expect(markdown(tree)).toEqual([
      "Plain **text** with a [link](https://notes.example.test).",
      "| a | b |\n| - | - |\n| ![x](images/chart.png) | 2 |",
      "```md\n![x](images/chart.png)\n```",
    ]);
  });
});

describe("C3: a title of center, right or left puts the image on its own line, so aligned", () => {
  it("aligns by the title, whatever its letter case and the spaces around it; other titles align nothing", () => {
    open(FIXTURES.c3);
    const tree = render();
    expect(flow(tree)).toEqual([
      "Intro",
      "<Weekly chart>",
      "middle",
      "<Team photo>",
      "more",
      "<Tall poster>",
      "then",
      "<Weekly chart>",
      "and",
      "<Team photo>",
      "end.",
    ]);
    const block = tree.find((el) => named(el, "ImageBlock"))!;
    const rowsOf = all((block.type as (props: unknown) => El)(block.props).props.children as ReactNode).filter(
      (el) => el.type === "View" && all(el.props.children as ReactNode).some((child) => named(child, "DocImage")),
    );
    expect(rowsOf.map((row) => row.props.style)).toEqual([
      { alignItems: "center" },
      { alignItems: "flex-end" },
      { alignItems: "flex-start" },
      expect.objectContaining({ flexDirection: "row", flexWrap: "wrap" }),
      expect.objectContaining({ flexDirection: "row", flexWrap: "wrap" }),
    ]);
  });
});

describe("C4: pressing a drawn image enlarges it", () => {
  it("opens a full-width view of that image, and Close puts the document back", () => {
    open(FIXTURES.c4);
    let tree = render();
    expect(tree.some((el) => named(el, "ImageZoom"))).toBe(false);
    press(frames(tree)[0]);
    tree = render();
    const zoom = tree.find((el) => named(el, "ImageZoom"))!;
    expect(zoom.props.image).toEqual({ uri: `data:image/png;base64,${CHART.bytes}`, alt: "Weekly chart", ratio: 2 });
    const [cover] = all((zoom.type as (props: unknown) => El)(zoom.props));
    expect(cover.props.style).toMatchObject({ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 });
    const large = pictures(tree).at(-1)!;
    expect(uriOf(large)).toBe(`data:image/png;base64,${CHART.bytes}`);
    expect(large.props.style).toEqual({ width: "100%", aspectRatio: 2 });
    const close = tree.find((el) => named(el, "Button") && el.props.label === "Close")!;
    press(close);
    tree = render();
    expect(tree.some((el) => named(el, "ImageZoom"))).toBe(false);
    expect(pictures(tree)).toHaveLength(1);
  });

  it("a press on the enlarged image closes it too", () => {
    open(FIXTURES.c4);
    press(frames(render())[0]);
    const enlarged = frames(render()).find((el) => el.props.accessibilityLabel === "Close the enlarged image")!;
    press(enlarged);
    expect(render().some((el) => named(el, "ImageZoom"))).toBe(false);
  });
});

describe("C9: an uploaded GIF is drawn like any other image", () => {
  it("draws it inline as an image from its bytes, not as a labelled box", () => {
    open(FIXTURES.c9, [CHART, PHOTO, ANIMATED]);
    const tree = render();
    expect(pictures(tree).map(uriOf)).toEqual([
      `data:image/png;base64,${CHART.bytes}`,
      `data:image/jpeg;base64,${PHOTO.bytes}`,
      `data:image/gif;base64,${ANIMATED.bytes}`,
    ]);
    expect(pictures(tree)[2].props).toMatchObject({ accessibilityLabel: "Red and blue", resizeMode: "contain" });
    expect(frames(tree)[2].props.style).toEqual({ width: "100%", maxWidth: 32, aspectRatio: 2 });
    expect(boxes(tree)).toEqual([]);
    expect(getSize).not.toHaveBeenCalled();
  });

  it("draws it in the enlarged view as an image, and Close puts the document back", () => {
    open("![Red and blue](images/two-frame.gif)\n", [ANIMATED]);
    press(frames(render())[0]);
    let tree = render();
    const zoom = tree.find((el) => named(el, "ImageZoom"))!;
    expect(zoom.props.image).toEqual({ uri: `data:image/gif;base64,${ANIMATED.bytes}`, alt: "Red and blue", ratio: 2 });
    const large = pictures(tree).at(-1)!;
    expect(uriOf(large)).toBe(`data:image/gif;base64,${ANIMATED.bytes}`);
    expect(large.props).toMatchObject({ accessibilityLabel: "Red and blue" });
    expect(large.props.style).toEqual({ width: "100%", aspectRatio: 2 });
    expect(boxes(tree)).toEqual([]);
    press(tree.find((el) => named(el, "Button") && el.props.label === "Close")!);
    tree = render();
    expect(tree.some((el) => named(el, "ImageZoom"))).toBe(false);
    expect(pictures(tree)).toHaveLength(1);
  });
});

describe("C10: an uploaded image that fails to decode falls back to its labelled box", () => {
  it("shows the box in the document once the image reports an error, and leaves other images alone", () => {
    open(FIXTURES.c9, [CHART, PHOTO, ANIMATED]);
    const gif = pictures(render())[2];
    (gif.props.onError as () => void)();
    const tree = render();
    expect(pictures(tree)).toHaveLength(2);
    expect(boxes(tree)).toEqual(["image · Red and blue"]);
  });

  it("shows the box in the enlarged view too", () => {
    open("![Red and blue](images/two-frame.gif)\n", [ANIMATED]);
    press(frames(render())[0]);
    const large = pictures(render()).at(-1)!;
    (large.props.onError as () => void)();
    const tree = render();
    expect(boxes(tree)).toContain("image · Red and blue");
    expect(pictures(tree)).toHaveLength(1);
  });
});

describe("C5: an https image on another site waits for a press", () => {
  it("shows a box with its host and asks the site for nothing", () => {
    open(FIXTURES.c5);
    const tree = render();
    expect(flow(tree)).toEqual(["The whiteboard:", `[${EXTERNAL_HOST}]`]);
    expect(texts(tree)).toContain(EXTERNAL_HOST);
    expect(pictures(tree)).toEqual([]);
    expect(getSize).not.toHaveBeenCalled();
  });

  it("loads when pressed, then draws it at its own shape; a press on it enlarges it", () => {
    open(FIXTURES.c5);
    let tree = render();
    press(tree.find((el) => el.type === "Pressable" && el.props.accessibilityLabel === `Load image from ${EXTERNAL_HOST}`)!);
    expect(getSize).toHaveBeenCalledTimes(1);
    expect(getSize.mock.calls[0][0]).toBe(EXTERNAL_URL);
    tree = render();
    expect(pictures(tree)).toEqual([]);
    expect(boxes(tree)).toEqual([`Loading · ${EXTERNAL_HOST}`]);
    getSize.mock.calls[0][1](800, 200);
    tree = render();
    expect(pictures(tree).map(uriOf)).toEqual([EXTERNAL_URL]);
    expect(frames(tree)[0].props.style).toEqual({ width: "100%", maxWidth: 800, aspectRatio: 4 });
    press(frames(tree)[0]);
    expect(render().find((el) => named(el, "ImageZoom"))!.props.image).toEqual({ uri: EXTERNAL_URL, alt: "Board", ratio: 4 });
  });

  it("an image loaded at one address shows the box again when another address takes its place", () => {
    const other = "https://drawings.example.test/board-v2.png";
    open(FIXTURES.c5);
    press(render().find((el) => el.type === "Pressable" && el.props.accessibilityLabel === `Load image from ${EXTERNAL_HOST}`)!);
    getSize.mock.calls[0][1](800, 200);
    expect(pictures(render()).map(uriOf)).toEqual([EXTERNAL_URL]);
    // Another review, or a new version, with an image of another address in the same place.
    open(`The whiteboard: ![Board](${other})\n`);
    let tree = render();
    expect(pictures(tree)).toEqual([]);
    expect(boxes(tree)).toEqual(["drawings.example.test"]);
    expect(getSize).toHaveBeenCalledTimes(1);
    // A late answer about the old address changes nothing here.
    getSize.mock.calls[0][1](800, 200);
    tree = render();
    expect(pictures(tree)).toEqual([]);
    expect(boxes(tree)).toEqual(["drawings.example.test"]);
  });

  it("says so when the image does not load, and a press tries again", () => {
    open(FIXTURES.c5);
    press(render().find((el) => el.type === "Pressable" && el.props.accessibilityLabel === `Load image from ${EXTERNAL_HOST}`)!);
    getSize.mock.calls[0][2]();
    const tree = render();
    expect(boxes(tree)).toEqual([`Could not load · ${EXTERNAL_HOST}`]);
    expect(pictures(tree)).toEqual([]);
    press(tree.find((el) => el.type === "Pressable" && el.props.accessibilityLabel === `Load image from ${EXTERNAL_HOST}`)!);
    expect(getSize).toHaveBeenCalledTimes(2);
  });
});

describe("C6: any other image is a box", () => {
  it('reads "image · alt" for a path not uploaded, http:, data: and another scheme, and loads nothing', () => {
    open(FIXTURES.c6);
    const tree = render();
    expect(boxes(tree)).toEqual(["image · Missing", "image · Plain http", "image · Inline data", "image · Ftp", "image"]);
    expect(texts(tree)).toEqual(expect.arrayContaining(["image · Missing", "image · Ftp"]));
    expect(pictures(tree)).toEqual([]);
    expect(getSize).not.toHaveBeenCalled();
    // A box that loads nothing cannot be pressed.
    const block = tree.indexOf(tree.find((el) => named(el, "ImageBlock"))!);
    const gutter = tree.findIndex((el, i) => i > block && named(el, "Gutter"));
    expect(tree.slice(block, gutter).filter((el) => el.type === "Pressable")).toEqual([]);
  });
});

describe("C7: a paragraph of only images leaves no empty text block", () => {
  it("draws the images and boxes and hands Markdown nothing", () => {
    open(FIXTURES.c7);
    const tree = render();
    expect(markdown(tree)).toEqual([]);
    expect(flow(tree)).toEqual(["<Weekly chart>", "<Team photo>", "[image · Missing]"]);
  });
});

describe("C8: a passage with an image still takes comments", () => {
  const gutters = (tree: El[]) => tree.filter((el) => named(el, "Gutter"));
  const quoteBox = (tree: El[]) => tree.find((el) => el.type === "TextInput" && el.props.multiline === true && el.props.placeholder === undefined);

  it("every passage has its bubble, and a comment on the image passage's text is listed under it", () => {
    open(FIXTURES.c8, UPLOADED, [{ quote: "and then held.", body: "why?" }]);
    const tree = render();
    expect(gutters(tree).map((el) => el.props.count)).toEqual([0, 1, 0, 0]);
    const cards = tree.filter((el) => named(el, "CommentCard"));
    expect(cards.map((el) => (el.props.comment as ReviewComment).body)).toEqual(["why?"]);
    // The card sits between the image passage's body and its own bubble.
    const at = (el: El) => tree.indexOf(el);
    expect(at(cards[0])).toBeGreaterThan(at(tree.find((el) => named(el, "ImageBlock"))!));
    expect(at(cards[0])).toBeLessThan(at(gutters(tree)[1]));
  });

  it("a tap on the bubble opens the composer with the passage's usual quote", () => {
    open(FIXTURES.c8);
    const blocks = splitBlocks(FIXTURES.c8);
    press(gutters(render())[1]);
    let tree = render();
    expect(gutters(tree).map((el) => el.props.selected)).toEqual([false, true, false, false]);
    expect(quoteBox(tree)!.props.value).toBe(defaultQuote(blocks[1]));
    // The passage of only an image takes one as well.
    press(gutters(tree)[2]);
    tree = render();
    expect(gutters(tree).map((el) => el.props.selected)).toEqual([false, false, true, false]);
    expect(quoteBox(tree)!.props.value).toBe(defaultQuote(blocks[2]));
  });

  it("the quote and anchor text of a passage with an image are what they were", () => {
    const blocks = splitBlocks(FIXTURES.c8);
    expect(blocks.map((block) => block.kind)).toEqual(["text", "text", "text", "text"]);
    // The default quote keeps the alt text; Review Web's anchoring text has no text for an image.
    expect(defaultQuote(blocks[1])).toBe("Sales rose in March Weekly chart and then held.");
    expect(blockText(blocks[1])).toBe("Sales rose in March  and then held.");
    expect(defaultQuote(blocks[2])).toBe("Weekly chart");
    expect(blockText(blocks[2])).toBe("");
  });
});
