// What Home says under the search box when no row is listed: a pasted share link that is not a Review
// link is refused on its own, without claiming Home has no reviews; a keyword with no hits still says
// "Nothing matches."; a Home with no reviews still says how to get one. Every link here is demo data.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeList, HomeRow } from "../shared/review";

// Home is drawn from plain elements; nothing here needs a native renderer.
// These cases test Home's rows and words, the same layout with pairing on or off; they draw it without the
// pairing block (test/pair.test.ts covers pairing).
vi.mock("../shared/features", () => ({ PAIRING: false, DECIDING: false }));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));

const clipboard = vi.hoisted(() => ({ copyText: (_text: string): Promise<void> => Promise.resolve() }));
const toast = vi.hoisted(() => ({ show: (..._a: unknown[]) => {}, error: (..._a: unknown[]) => {} }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  Loading: "Loading",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  copyText: (text: string) => clipboard.copyText(text),
  useToast: () => toast,
}));
// Every RPC answers with the origins this computer counts now: only the public service. A test can
// hold the answers back and settle them later.
const origins = vi.hoisted(() => ({ held: null as null | (() => void)[] }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => () => {
    const answer = { paired: ["https://review.spacedock.md"] };
    if (!origins.held) return Promise.resolve(answer);
    const held = origins.held;
    return new Promise((resolve) => held.push(() => resolve(answer)));
  },
  useSubscription: () => {},
}));

// The data Home last fetched; a refetch replaces it.
const query = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: query.data, isPending: false, isError: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
}));

// A tiny hook store, so Home can be drawn again with the state it set (the search keyword).
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useMemo: <T>(make: () => T) => make(),
    useState: <T>(initial: T) => {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = initial;
      return [hooks.slots[i] as T, (next: T) => (hooks.slots[i] = next)] as const;
    },
  };
});

const { HomeView, Row } = await import("../client/home-view");
const { ToolButton } = await import("../client/ui");
type Look = Parameters<typeof HomeView>[0]["look"];
const look = {
  theme: { colors: new Proxy({}, { get: () => "#000000" }) },
  brand: { mono: "monospace", dark: false, tint: "#fff", ink: "#000" },
} as unknown as Look;

const FUTURE = new Date(Date.now() + 5 * 86_400_000).toISOString();
const row = (over: Partial<HomeRow> & Pick<HomeRow, "shareUrl">): HomeRow => ({
  title: "Ship the plan?",
  documentName: "plan.md",
  localPath: null,
  source: "published",
  createdAt: "2026-12-01T00:00:00Z",
  expiresAt: FUTURE,
  revokedAt: null,
  openedAt: null,
  state: "active",
  ...over,
});
const list = (rows: HomeRow[]): HomeList => ({
  rows,
  paired: ["https://review.spacedock.md"],
  listError: null,
  fetchedAt: "2026-12-08T00:00:00Z",
});


/** Draws a tree down to its plain elements, expanding Home's own components. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === Row || el.type === ToolButton) return expand((el.type as (p: object) => ReactNode)(el.props));
  return { ...el, props: { ...el.props, children: expand(el.props.children) } } as ReactNode;
}

/** Every string drawn inside a Text, in order. */
function texts(node: ReactNode, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => texts(n, out));
  else if (isValidElement(node)) {
    const p = node.props as { children?: ReactNode };
    if (node.type === "Text") {
      const own = ([] as ReactNode[]).concat(p.children).filter((c) => typeof c === "string" || typeof c === "number");
      if (own.length) out.push(own.join(""));
    }
    texts(p.children, out);
  }
  return out;
}

let onOpen = vi.fn();
function drawHome() {
  hooks.index = 0;
  const home = HomeView({ look, compact: true, onOpen }) as ReactElement<object>;
  return expand((home.type as (p: object) => ReactNode)(home.props));
}
function find(node: ReactNode, test: (el: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, test)).find(Boolean);
  if (!isValidElement(node)) return undefined;
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  return test(el) ? el : find(el.props.children, test);
}
function type(text: string) {
  (find(drawHome(), (el) => el.type === "TextInput")!.props.onChangeText as (t: string) => void)(text);
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const SIX = ["one", "two", "three", "four", "five", "six"].map((id, i) =>
  row({ shareUrl: `https://review.spacedock.md/r/demo_${id}`, title: `Demo review ${id}`, source: i < 4 ? "published" : "opened" }),
);
const NO_REVIEWS = "No reviews yet. Publish one with /review <file.md>, or paste a share link above.";
const REFUSAL =
  "example.com is not a Spacedock Review service this computer knows. " +
  "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.";

beforeEach(() => {
  hooks.slots = [];
  origins.held = null;
  onOpen = vi.fn();
});

const pressOpen = () => {
  const open = find(drawHome(), (el) => el.props.label === "Open" && typeof el.props.onPress === "function")!;
  (open.props.onPress as () => void)();
};
/** Holds the origins answers back; returns a function that settles every held one, then waits. */
function holdOrigins() {
  const held: (() => void)[] = [];
  origins.held = held;
  return async () => {
    for (const settle of held.splice(0)) settle();
    await flush();
  };
}

describe("what Home says when no row is listed", () => {
  it("a pasted link that is not a Review link is refused without saying Home has no reviews", async () => {
    query.data = list(SIX);
    type("https://example.com/r/abc123");
    let shown = texts(drawHome());
    expect(shown).not.toContain(NO_REVIEWS);
    expect(shown).not.toContain("Nothing matches.");
    const open = find(drawHome(), (el) => el.props.label === "Open" && typeof el.props.onPress === "function")!;
    (open.props.onPress as () => void)();
    await flush();
    shown = texts(drawHome());
    expect(shown).toContain(REFUSAL);
    expect(shown.join(" ")).not.toMatch(/\brr\b/);
    expect(shown).not.toContain(NO_REVIEWS);
  });

  it("a keyword with no hits says Nothing matches.", () => {
    query.data = list(SIX);
    type("zebra");
    const shown = texts(drawHome());
    expect(shown).toContain("Nothing matches.");
    expect(shown).not.toContain(NO_REVIEWS);
  });

  it("a Home with no reviews says how to get one", () => {
    query.data = list([]);
    const shown = texts(drawHome());
    expect(shown).toContain(NO_REVIEWS);
    expect(shown).not.toContain("Nothing matches.");
  });

  it("a keyword that hits lists rows and says neither", () => {
    query.data = list(SIX);
    type("three");
    const shown = texts(drawHome());
    expect(shown).toContain("Demo review three");
    expect(shown).not.toContain("Nothing matches.");
    expect(shown).not.toContain(NO_REVIEWS);
  });

  it("a refusal that arrives after the field was cleared is dropped: only the empty Home's text shows", async () => {
    query.data = list([]);
    type("https://example.com/r/abc123");
    const settle = holdOrigins();
    pressOpen();
    type("");
    await settle();
    const shown = texts(drawHome());
    expect(shown).not.toContain(REFUSAL);
    expect(shown).toContain(NO_REVIEWS);
  });

  it("a link that counts does not open when the field changed before the answer came", async () => {
    query.data = list(SIX);
    type("https://review.spacedock.md/r/demo_seven");
    const settle = holdOrigins();
    pressOpen();
    type("https://review.spacedock.md/r/demo_seve");
    await settle();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("of two Opens, only the newer one's answer counts", async () => {
    query.data = list(SIX);
    type("https://example.com/r/abc123");
    const settle = holdOrigins();
    pressOpen();
    type("https://review.spacedock.md/r/demo_seven");
    pressOpen();
    await settle();
    expect(onOpen.mock.calls).toEqual([["https://review.spacedock.md/r/demo_seven"]]);
    expect(texts(drawHome())).not.toContain(REFUSAL);
  });

  it("an answer that is still current opens the link", async () => {
    query.data = list(SIX);
    type("https://review.spacedock.md/r/demo_seven");
    const settle = holdOrigins();
    pressOpen();
    await settle();
    expect(onOpen.mock.calls).toEqual([["https://review.spacedock.md/r/demo_seven"]]);
  });
});
