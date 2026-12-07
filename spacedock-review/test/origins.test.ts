// Which share links count, end to end: review.spacedock.md, and origins rr on this computer is paired
// with. Hosts are example hosts; credentials are fake and live in a temp XDG_STATE_HOME.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, roomCookie, tempState, writeCredential } from "./helpers";

const REDDIT = "https://www.reddit.com/r/programming";
const PUBLIC_SHARE = "https://review.spacedock.md/r/abc123";
const PAIRED = "https://relay.example.test";
const PAIRED_SHARE = `${PAIRED}/r/abc123`;
const OTHER_SHARE = "https://other.example.test/r/abc123";
const REFUSAL = /is not a Spacedock Review service this computer knows/;

async function loadClient() {
  vi.resetModules();
  return import("../client/links");
}
async function loadRelay() {
  vi.resetModules();
  return import("../server/relay");
}

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  await state.cleanup();
});

type Links = Awaited<ReturnType<typeof loadClient>>;
/** What the two message transformers make of `text`, as an assistant message and as a user message. */
function transformBoth(links: Links, text: string) {
  const [assistant, user] = links.reviewLinkTransformers;
  return {
    assistant: assistant.transform({ item: { type: "assistant_message", text } as never, phase: "complete" }),
    user: user.transform({ item: { type: "user_message", text, messageId: "m1" } as never, phase: "complete" }),
  };
}
const card = (role: string, text: string, shareUrls: string[]) => ({
  items: [{ type: "plugin", kind: "review-message", version: 1, data: { text, shareUrls, role } }],
});

describe("chat messages (client transformers)", () => {
  it("case 1: leaves a reddit /r/ link as it is, in assistant and user messages", async () => {
    const links = await loadClient();
    const text = `Have a look at ${REDDIT} later.`;
    expect(transformBoth(links, text)).toEqual({ assistant: undefined, user: undefined });
    links.setPairedOrigins([PAIRED]);
    expect(transformBoth(links, text)).toEqual({ assistant: undefined, user: undefined });
  });

  it("case 2: gives a review.spacedock.md link its card, as before", async () => {
    const links = await loadClient();
    const text = `Please review ${PUBLIC_SHARE}.`;
    expect(transformBoth(links, text)).toEqual({
      assistant: card("assistant", text, [PUBLIC_SHARE]),
      user: card("user", text, [PUBLIC_SHARE]),
    });
  });

  it("case 3: gives a paired origin's link a card, and an unpaired one none", async () => {
    // The daemon reads the paired origins from a test rr credential folder.
    await writeCredential(state.dir, PAIRED);
    const { pairedOrigins } = await loadRelay();
    const paired = await pairedOrigins();
    expect(paired).toEqual([PAIRED]);

    const links = await loadClient();
    links.setPairedOrigins(paired);
    const text = `Paired ${PAIRED_SHARE}`;
    expect(transformBoth(links, text)).toEqual({
      assistant: card("assistant", text, [PAIRED_SHARE]),
      user: card("user", text, [PAIRED_SHARE]),
    });
    expect(transformBoth(links, `Unpaired ${OTHER_SHARE}`)).toEqual({ assistant: undefined, user: undefined });
    // A message with both gets a card for the paired link only.
    const both = `${OTHER_SHARE} and ${PAIRED_SHARE}`;
    expect(transformBoth(links, both).assistant).toEqual(card("assistant", both, [PAIRED_SHARE]));
  });
});

describe("daemon refuses links on origins that do not count, before any request", () => {
  it("case 4: openReview refuses a reddit link with a plain message and no fetch", async () => {
    const { openReview } = await loadRelay();
    const calls = mockFetch(() => json({}));
    await expect(openReview(REDDIT)).rejects.toThrow(
      "www.reddit.com is not a Spacedock Review service this computer knows. " +
        "Only review.spacedock.md links and links on a server rr here is paired with open in Paseo.",
    );
    await expect(openReview(OTHER_SHARE)).rejects.toThrow(REFUSAL);
    expect(calls).toHaveLength(0);
  });

  it("case 4: postComment refuses a reddit link with no fetch", async () => {
    const { postComment } = await loadRelay();
    const calls = mockFetch(() => json({}));
    await expect(
      postComment({ shareUrl: REDDIT, briefingId: "briefing:abc123", quote: "q", body: "b", name: "" }),
    ).rejects.toThrow(REFUSAL);
    expect(calls).toHaveLength(0);
  });

  it("case 4: Home lists no row on an origin that does not count, and asks no server", async () => {
    const dir = join(state.dir, "paseo-spacedock-review");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "opened.json"),
      JSON.stringify([
        { shareUrl: REDDIT, title: "Not a review", documentName: null, openedAt: "2026-12-05T00:00:00Z" },
        { shareUrl: PUBLIC_SHARE, title: "A review", documentName: "a.md", openedAt: "2026-12-04T00:00:00Z" },
      ]),
    );
    vi.resetModules();
    const { listHome } = await import("../server/home");
    const calls = mockFetch(() => json({}));
    const home = await listHome();
    expect(home.rows.map((r) => r.shareUrl)).toEqual([PUBLIC_SHARE]);
    expect(calls).toHaveLength(0);
  });

  it("case 4: the agent tool refuses a reddit link without a request", async () => {
    vi.resetModules();
    const { showReviewTool } = await import("../server/card-tool");
    const calls = mockFetch(() => json({}));
    const result = await showReviewTool.execute({ url: REDDIT }, { agent: { id: "a1" } } as never);
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(REFUSAL) });
    expect(calls).toHaveLength(0);
  });

  it("case 4: `/review https://www.reddit.com/r/x` shows the message and opens nothing", async () => {
    const links = await loadClient();
    const command = links.reviewCommand("review-panel");
    const open = vi.fn();
    const rpcCalls: string[] = [];
    const rpc = vi.fn(async (contract: { name: string }) => {
      rpcCalls.push(contract.name);
      return { paired: [] };
    });
    await expect(
      command.onSubmit({
        args: "https://www.reddit.com/r/x",
        rpc,
        workspace: { id: "w1", directory: "/tmp/w" },
        workspaceLayout: { open },
      } as never),
    ).rejects.toThrow(
      "www.reddit.com is not a Spacedock Review service this computer knows. " +
        "Only review.spacedock.md links and links on a server rr here is paired with open in Paseo.",
    );
    // It asked the daemon for the paired origins, published nothing and opened no panel.
    expect(rpcCalls).toEqual(["review.origins"]);
    expect(open).not.toHaveBeenCalled();
  });

  it("still opens a paired origin's link", async () => {
    await writeCredential(state.dir, PAIRED);
    const { openReview } = await loadRelay();
    const calls = mockFetch(() => json(enterAnswer(), { cookies: [roomCookie()] }));
    await expect(openReview(PAIRED_SHARE)).resolves.toMatchObject({ shareUrl: PAIRED_SHARE });
    expect(calls.map((c) => c.url)).toContain(PAIRED_SHARE);
  });
});

describe("case 5: a pairing made while Paseo runs counts without a restart", () => {
  it("the daemon reads the credential folder on every request, so a new pairing opens at once", async () => {
    const { openReview } = await loadRelay();
    const calls = mockFetch(() => json(enterAnswer(), { cookies: [roomCookie()] }));
    await expect(openReview(PAIRED_SHARE)).rejects.toThrow(REFUSAL);
    expect(calls).toHaveLength(0);
    await writeCredential(state.dir, PAIRED); // `rr pair` after the plugin loaded
    await expect(openReview(PAIRED_SHARE)).resolves.toMatchObject({ shareUrl: PAIRED_SHARE });
  });

  it("the daemon's watch sends the paired origins at once and again within one refresh", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const { watchOrigins } = await import("../server/origins");
      const { ORIGINS_REFRESH_MS } = await import("../shared/review");
      expect(ORIGINS_REFRESH_MS).toBe(10_000);
      const events: string[][] = [];
      const abort = new AbortController();
      await watchOrigins(async (event) => void events.push(event.paired), abort.signal);
      expect(events).toEqual([[]]);

      await writeCredential(state.dir, PAIRED);
      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS);
      await vi.waitFor(() => expect(events).toEqual([[], [PAIRED]]), { timeout: 2000, interval: 10 });

      // No change, no event; after abort, no more looks.
      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS * 2);
      expect(events).toHaveLength(2);
      abort.abort();
      await writeCredential(state.dir, OTHER_SHARE.replace(/\/r\/.*$/, ""));
      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS * 2);
      expect(events).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the client takes each event, so the next message with the new origin gets its card", async () => {
    const links = await loadClient();
    let onEvent: ((event: { paired: string[] }) => void) | undefined;
    const release = vi.fn();
    const subscribe = vi.fn((contract: { name: string }, _input: unknown, handler: typeof onEvent) => {
      expect(contract.name).toBe("review.origins.watch");
      onEvent = handler;
      return Object.assign(release, { ready: Promise.resolve(), release: async () => {} });
    });
    const stop = links.watchPairedOrigins({ subscribe } as never);
    const text = `See ${PAIRED_SHARE}`;
    onEvent?.({ paired: [] });
    expect(transformBoth(links, text).assistant).toBeUndefined();
    onEvent?.({ paired: [PAIRED] }); // the daemon saw the new pairing
    expect(transformBoth(links, text).assistant).toEqual(card("assistant", text, [PAIRED_SHARE]));
    stop();
    expect(release).toHaveBeenCalled();
  });

  it("`/review` asks the daemon again before refusing, so a fresh pairing opens", async () => {
    const links = await loadClient();
    const command = links.reviewCommand("review-panel");
    const open = vi.fn();
    const rpc = vi.fn(async () => ({ paired: [PAIRED] }));
    await command.onSubmit({
      args: PAIRED_SHARE,
      rpc,
      workspace: { id: "w1", directory: "/tmp/w" },
      workspaceLayout: { open },
    } as never);
    expect(open).toHaveBeenCalledWith({ panelId: "review-panel" }, { placement: { type: "beside" } });
    expect(links.isReviewLink(PAIRED_SHARE)).toBe(true);
  });
});
