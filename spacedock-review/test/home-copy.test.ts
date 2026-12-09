// Copy link on Home's rows: each active row has a copy icon beside it that copies the row's own share link,
// says how it went the way the panel's Copy link does, and opens nothing.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FAILED, LINK_COPIED } from "../client/copy-link";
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
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => () => Promise.resolve({}), useSubscription: () => {} }));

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
const PAST = "2001-01-01T00:00:00Z";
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

type Press = { label: string; role?: string; disabled?: boolean; onPress?(): void; props: Record<string, unknown> };

/** Draws a tree down to its plain elements, expanding Home's own components. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === Row || el.type === ToolButton) return expand((el.type as (p: object) => ReactNode)(el.props));
  return { ...el, props: { ...el.props, children: expand(el.props.children) } } as ReactNode;
}

/** Every pressable in a drawn tree, in order, with the pressables found inside it. */
function pressables(node: ReactNode, out: (Press & { inside: Press[] })[] = []) {
  const walk = (n: ReactNode, into: Press[][]) => {
    if (Array.isArray(n)) return n.forEach((c) => walk(c, into));
    if (!isValidElement(n)) return;
    const p = (n as ReactElement<Record<string, unknown> & { children?: ReactNode }>).props;
    if (n.type === "Pressable") {
      const entry = {
        label: String(p.accessibilityLabel),
        role: p.accessibilityRole as string | undefined,
        disabled: p.disabled as boolean | undefined,
        onPress: p.onPress as (() => void) | undefined,
        props: p,
        inside: [] as Press[],
      };
      into.forEach((list) => list.push(entry));
      out.push(entry);
      walk(p.children as ReactNode, [...into, entry.inside]);
      return;
    }
    walk(p.children as ReactNode, into);
  };
  walk(node, []);
  return out;
}

/** Draws one row as Home does, with spies for opening and copying. */
function drawRow(r: HomeRow) {
  const onOpen = vi.fn();
  const onCopy = vi.fn();
  const found = pressables(expand(Row({ look, row: r, onOpen, onCopy })));
  return { onOpen, onCopy, found, copy: found.find((p) => p.label.startsWith("Copy link")) };
}

/** Draws Home (again) with the data it last fetched and the keyword it holds. */
function drawHome(onOpen = vi.fn()) {
  hooks.index = 0;
  // With pairing off, HomeView hands its props to the layout that draws Home; draw that layout.
  const home = HomeView({ look, compact: false, onOpen }) as ReactElement<object>;
  const layout = home.type as (p: object) => ReactNode;
  return { tree: expand(layout(home.props)), onOpen };
}
const homePressables = (tree: ReactNode) => pressables(tree);
const setKeyword = (tree: ReactNode, text: string) => {
  const find = (n: ReactNode): ((t: string) => void) | undefined => {
    if (Array.isArray(n)) return n.map(find).find(Boolean);
    if (!isValidElement(n)) return undefined;
    const p = n.props as { onChangeText?(t: string): void; children?: ReactNode };
    return n.type === "TextInput" ? p.onChangeText : find(p.children);
  };
  find(tree)?.(text);
};

/** A clipboard write that resolves or rejects when the test says. */
function deferred() {
  let settle!: { resolve(): void; reject(e: Error): void };
  const promise = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  return { promise, ...settle };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let writes: string[];
let shown: unknown[][];
let errors: unknown[][];
beforeEach(() => {
  hooks.slots = [];
  writes = [];
  shown = [];
  errors = [];
  toast.show = (...a) => void shown.push(a);
  toast.error = (...a) => void errors.push(a);
  clipboard.copyText = (text) => {
    writes.push(text);
    return Promise.resolve();
  };
});

const SAME_TITLE = [
  row({ shareUrl: "https://review.spacedock.md/r/share_A" }),
  row({ shareUrl: "https://review.example.test/r/share_B?v=2", source: "opened", openedAt: "2026-12-07T00:00:00Z" }),
  row({ shareUrl: "https://review.spacedock.md/r/share_C#quote-1" }),
  row({ shareUrl: "https://review.example.test:8443/r/share_D?v=3#quote-2", source: "opened" }),
  row({ shareUrl: "https://review.spacedock.md/r/share_E", title: null }),
];

// Home draws published rows first, then opened ones.
const ON_SCREEN = [
  ...SAME_TITLE.filter((r) => r.source === "published"),
  ...SAME_TITLE.filter((r) => r.source === "opened"),
];

describe("case 1: exact copy", () => {
  it.each(SAME_TITLE.map((r) => [r.shareUrl, r] as const))(
    "copies only %s, once, then says Link copied once",
    async (url) => {
      query.data = list(SAME_TITLE);
      const { tree } = drawHome();
      const buttons = homePressables(tree).filter((p) => p.label.startsWith("Copy link"));
      expect(buttons).toHaveLength(SAME_TITLE.length);
      buttons[ON_SCREEN.findIndex((r) => r.shareUrl === url)].onPress?.();
      await flush();
      expect(writes).toEqual([url]);
      expect(shown).toEqual([[LINK_COPIED, { variant: "success" }]]);
      expect(errors).toEqual([]);
    },
  );

  it("says Link copied only after the write resolves, even when the filter hid the row meanwhile", async () => {
    const write = deferred();
    clipboard.copyText = (text) => {
      writes.push(text);
      return write.promise;
    };
    query.data = list(SAME_TITLE);
    let { tree } = drawHome();
    const copies = homePressables(tree).filter((p) => p.label.startsWith("Copy link"));
    copies[ON_SCREEN.findIndex((r) => r.source === "opened")].onPress?.();
    setKeyword(tree, "nothing matches this");
    ({ tree } = drawHome());
    expect(homePressables(tree).filter((p) => p.label.startsWith("Copy link"))).toHaveLength(0);
    await flush();
    expect(shown).toEqual([]);
    write.resolve();
    await flush();
    expect(writes).toEqual(["https://review.example.test/r/share_B?v=2"]);
    expect(shown).toEqual([[LINK_COPIED, { variant: "success" }]]);
  });
});

describe("case 2: press isolation", () => {
  it("the copy icon copies once and opens nothing; the row body opens once and copies nothing", () => {
    for (const r of SAME_TITLE) {
      const { onOpen, onCopy, found, copy } = drawRow(r);
      copy?.onPress?.();
      expect(onCopy.mock.calls).toEqual([[r.shareUrl]]);
      expect(onOpen).not.toHaveBeenCalled();
      found.find((p) => p.label.startsWith("Open"))?.onPress?.();
      expect(onOpen.mock.calls).toEqual([[r.shareUrl]]);
      expect(onCopy).toHaveBeenCalledTimes(1);
    }
  });

  it("the icon and its padding are one pressable, beside the row body and not inside it", () => {
    const { found, copy } = drawRow(SAME_TITLE[0]);
    const open = found.find((p) => p.label.startsWith("Open"));
    // Two pressables, neither inside the other: a press lands on exactly one of them.
    expect(found).toHaveLength(2);
    expect(open?.inside).toEqual([]);
    expect(copy?.inside).toEqual([]);
    // The icon itself has no handler of its own: a press on its centre is a press on the button.
    const icon = copy?.props.children as ReactElement<Record<string, unknown>>;
    expect(icon.type).toBe("Icon");
    expect(icon.props.onPress).toBeUndefined();
  });

  it("with the search keyboard up, the first tap only closes it: it opens nothing and copies nothing", () => {
    // Home leaves keyboardShouldPersistTaps unset, so React Native's default "never" applies: the scroll
    // view takes the first tap to close the keyboard and neither the row nor its copy icon receives it.
    query.data = list(SAME_TITLE);
    const { tree } = drawHome();
    const scroll = tree as ReactElement<{ keyboardShouldPersistTaps?: string }>;
    expect(scroll.type).toBe("ScrollView");
    expect(scroll.props.keyboardShouldPersistTaps ?? "never").toBe("never");
  });
});

describe("case 3: clipboard refusal", () => {
  it("a synchronous throw shows COPY_FAILED once, no success, nothing opened; a retry succeeds", async () => {
    clipboard.copyText = () => {
      throw new Error("No clipboard");
    };
    query.data = list(SAME_TITLE);
    const { tree, onOpen } = drawHome();
    const copy = homePressables(tree).find((p) => p.label.startsWith("Copy link"));
    copy?.onPress?.();
    await flush();
    expect(errors).toEqual([[COPY_FAILED]]);
    expect(shown).toEqual([]);
    expect(onOpen).not.toHaveBeenCalled();
    clipboard.copyText = (text) => {
      writes.push(text);
      return Promise.resolve();
    };
    copy?.onPress?.();
    await flush();
    expect(writes).toEqual([SAME_TITLE[0].shareUrl]);
    expect(shown).toEqual([[LINK_COPIED, { variant: "success" }]]);
    expect(errors).toHaveLength(1);
  });

  it("a delayed rejection after the row was filtered away shows COPY_FAILED once; a retry succeeds", async () => {
    const write = deferred();
    clipboard.copyText = () => write.promise;
    query.data = list(SAME_TITLE);
    const onOpen = vi.fn();
    let { tree } = drawHome(onOpen);
    homePressables(tree)
      .find((p) => p.label.startsWith("Copy link"))
      ?.onPress?.();
    setKeyword(tree, "zzz");
    ({ tree } = drawHome(onOpen));
    write.reject(new Error("Clipboard denied"));
    await flush();
    expect(errors).toEqual([[COPY_FAILED]]);
    expect(shown).toEqual([]);
    expect(onOpen).not.toHaveBeenCalled();
    setKeyword(tree, "");
    ({ tree } = drawHome(onOpen));
    clipboard.copyText = (text) => {
      writes.push(text);
      return Promise.resolve();
    };
    homePressables(tree)
      .find((p) => p.label.startsWith("Copy link"))
      ?.onPress?.();
    await flush();
    expect(writes).toEqual([SAME_TITLE[0].shareUrl]);
    expect(shown).toEqual([[LINK_COPIED, { variant: "success" }]]);
    expect(errors).toHaveLength(1);
  });
});

describe("case 4: eligibility", () => {
  // Published rows carry the device listing's lifecycle, so they take every state.
  const published = [
    row({ shareUrl: "https://review.spacedock.md/r/published_revoked", state: "revoked", revokedAt: PAST }),
    row({ shareUrl: "https://review.spacedock.md/r/published_expired", state: "expired", expiresAt: PAST }),
    row({ shareUrl: "https://review.spacedock.md/r/published_active" }),
    row({ shareUrl: "https://review.spacedock.md/r/published_forever", expiresAt: null }),
  ];
  // Opened-only rows as Home's server builds them: no lifecycle data, always active.
  const opened = (id: string, title: string | null): HomeRow =>
    row({
      shareUrl: `https://review.spacedock.md/r/${id}`,
      title,
      documentName: null,
      source: "opened",
      createdAt: null,
      expiresAt: null,
      revokedAt: null,
      openedAt: "2026-12-07T00:00:00Z",
      state: "active",
    });
  const openedRows = [opened("opened_titled", "Someone else's"), opened("opened_untitled", null)];

  it("published rows have Copy only when active, with or without an expiry; every row keeps Open", () => {
    query.data = list([...published, ...openedRows]);
    const labels = homePressables(drawHome().tree).map((p) => p.label);
    expect(labels.filter((l) => l.startsWith("Copy link"))).toHaveLength(2 + openedRows.length);
    expect(labels.filter((l) => l.startsWith("Open"))).toHaveLength(published.length + openedRows.length);
    for (const r of published) {
      const { copy, found: rowFound, onOpen } = drawRow(r);
      expect(Boolean(copy)).toBe(r.state === "active");
      rowFound.find((p) => p.label.startsWith("Open"))?.onPress?.();
      expect(onOpen).toHaveBeenCalledWith(r.shareUrl);
    }
  });

  it("every opened-only row, as Home's server builds it, has Copy and Open", () => {
    for (const r of openedRows) {
      const { copy, found: rowFound, onOpen } = drawRow(r);
      expect(copy).toBeDefined();
      rowFound.find((p) => p.label.startsWith("Open"))?.onPress?.();
      expect(onOpen).toHaveBeenCalledWith(r.shareUrl);
    }
  });

  it("a cached active row that a refetch finds revoked loses Copy and keeps Open", () => {
    const active = row({ shareUrl: "https://review.spacedock.md/r/share_R" });
    query.data = list([active]);
    expect(homePressables(drawHome().tree).map((p) => p.label)).toEqual([
      "Open Ship the plan?",
      "Copy link to Ship the plan?",
    ]);
    query.data = list([{ ...active, state: "revoked", revokedAt: PAST }]);
    expect(homePressables(drawHome().tree).map((p) => p.label)).toEqual(["Open Ship the plan?"]);
  });

  it("a row whose expiry passes while Home stays open keeps Copy until the next fetch", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
      query.data = list([
        row({ shareUrl: "https://review.spacedock.md/r/share_T", expiresAt: "2026-12-08T10:00:30Z" }),
      ]);
      vi.setSystemTime(new Date("2026-12-08T10:01:00Z"));
      expect(homePressables(drawHome().tree).some((p) => p.label.startsWith("Copy link"))).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("case 5: accessibility", () => {
  it("Open and Copy are separately named buttons, untitled rows included", () => {
    const titled = drawRow(SAME_TITLE[0]).found;
    expect(titled.map((p) => [p.role, p.label, p.disabled ?? false])).toEqual([
      ["button", "Open Ship the plan?", false],
      ["button", "Copy link to Ship the plan?", false],
    ]);
    const untitled = drawRow(SAME_TITLE[4]).found;
    expect(untitled.map((p) => p.label)).toEqual(["Open share_E", "Copy link to share_E"]);
  });

  it("hover only changes the look; it calls neither handler", () => {
    const { found, onOpen, onCopy } = drawRow(SAME_TITLE[0]);
    for (const p of found) {
      expect(p.props.onHoverIn).toBeUndefined();
      const style = p.props.style as (s: { pressed: boolean; hovered?: boolean }) => object;
      expect(style({ pressed: false, hovered: true })).not.toEqual(style({ pressed: false, hovered: false }));
    }
    expect(onOpen).not.toHaveBeenCalled();
    expect(onCopy).not.toHaveBeenCalled();
  });

  it("when filtering or a refetch removes Copy, each row's Open stays and comes first", () => {
    const r = row({ shareUrl: "https://review.spacedock.md/r/share_F" });
    query.data = list([r, row({ shareUrl: "https://review.spacedock.md/r/share_G", title: "Other" })]);
    let { tree } = drawHome();
    expect(homePressables(tree).map((p) => p.label)).toEqual([
      "Open Ship the plan?",
      "Copy link to Ship the plan?",
      "Open Other",
      "Copy link to Other",
    ]);
    setKeyword(tree, "other");
    ({ tree } = drawHome());
    expect(homePressables(tree).map((p) => p.label)).toEqual(["Open Other", "Copy link to Other"]);
    query.data = list([{ ...r, state: "expired", expiresAt: PAST }]);
    setKeyword(tree, "");
    ({ tree } = drawHome());
    expect(homePressables(tree).map((p) => p.label)).toEqual(["Open Ship the plan?"]);
  });
});
