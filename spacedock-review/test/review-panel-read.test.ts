// The Review panel reads its requests with its own tab id: a Home tab that mounts after a card was
// pressed still finds the Home request that names it. ReviewPanel is called as a plain function, with
// React's hooks reduced to what one render and its effects need; no renderer is involved.
import { beforeEach, describe, expect, it, vi } from "vitest";

const effects: (() => void)[] = [];
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <T>(fn: T) => fn,
  useEffect: (effect: () => void) => void effects.push(effect),
  useMemo: <T>(make: () => T) => make(),
  useRef: <T>(current: T) => ({ current }),
  useState: <T>(initial: T) => [initial, () => {}],
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Dimensions: { get: () => ({ width: 390, height: 800 }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), isVisible: () => false, metrics: () => undefined },
  Platform: { OS: "web" },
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
const setTabState = vi.fn();
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: vi.fn(),
  useRpc: () => vi.fn(),
  useSubscription: vi.fn(),
  useTabState: (_tab: unknown, _schema: unknown, initial: unknown) => [initial, setTabState],
  useWorkspaceLayout: () => ({ get: () => ({ panes: [], tabs: [] }), open: vi.fn(), focus: vi.fn() }),
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({ data: undefined, isLoading: true, error: null }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), isFetching: () => 0, getQueryState: () => undefined }),
}));

const { ReviewPanel } = await import("../client/review-panel");
const { openHome, openReviewBeside } = await import("../client/open");

const theme = { colors: new Proxy({}, { get: () => "#000000" }) };

/** One render of the panel for `tabId`, then its effects, as React runs them after mounting. */
function mountPanel(workspaceId: string, tabId: string) {
  effects.length = 0;
  ReviewPanel({ theme, layout: { compact: false }, workspaceId, tab: { id: tabId } } as never);
  for (const effect of effects.splice(0)) effect();
}

beforeEach(() => {
  setTabState.mockClear();
});

describe("the Review panel follows the request meant for its own tab", () => {
  it("a Home tab mounting after a card was pressed becomes Home", () => {
    let next = 1;
    const tabs: { id: string; paneId: string; panelId: string }[] = [];
    const panes = [{ id: "center", kind: "main", tabIds: [] as string[], activeTabId: null }];
    const layout = {
      get: () => ({ panes, tabs, focusedTabId: null }) as never,
      open: vi.fn((_target: unknown, options?: { placement?: { type: string } }) => {
        const tabId = `panel-tab-${next++}`;
        const paneId = options?.placement?.type === "beside" ? "side" : "center";
        tabs.push({ id: tabId, paneId, panelId: "spacedock-review/review" });
        return { tabId, paneId };
      }),
      focus: vi.fn(),
    };
    openHome(layout, "panel-w1");
    const homeId = tabs.at(-1)!.id;
    openReviewBeside(layout, "panel-w1", "https://review.spacedock.md/r/card");
    mountPanel("panel-w1", homeId);
    expect(setTabState).toHaveBeenCalledWith({ history: [""], shared: false, seen: expect.any(Number), own: true });
  });
});
