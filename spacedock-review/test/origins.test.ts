// Which share links count, end to end: review.spacedock.md, and origins rr on this computer is paired
// with. Hosts are example hosts; credentials are fake and live in a temp XDG_STATE_HOME.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, rrDir, roomCookie, tempState, writeCredential } from "./helpers";

const REDDIT = "https://www.reddit.com/r/programming";
const PUBLIC_SHARE = "https://review.spacedock.md/r/abc123";
const PAIRED = "https://relay.example.test";
const PAIRED_SHARE = `${PAIRED}/r/abc123`;
const OTHER_SHARE = "https://other.example.test/r/abc123";
const REFUSAL = /is not a Spacedock Review service this computer knows/;
/** A workspace layout with no tabs open, as the fake layouts below report it. */
const noTabs = () => ({ panes: [], tabs: [] });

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
/** Feeds `paired` to the client the only way it learns it: an event from the daemon's watch. */
function watchSends(links: Links, paired: string[]) {
  links.watchPairedOrigins({
    subscribe: (_contract: unknown, _input: unknown, onEvent: (event: { paired: string[] }) => void) => {
      onEvent({ paired });
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
  } as never);
}
const card = (role: string, text: string, shareUrls: string[]) => ({
  items: [{ type: "plugin", kind: "review-message", version: 1, data: { text, shareUrls, role } }],
});

describe("chat messages (client transformers)", () => {
  it("case 1: leaves a reddit /r/ link as it is, in assistant and user messages", async () => {
    const links = await loadClient();
    const text = `Have a look at ${REDDIT} later.`;
    expect(transformBoth(links, text)).toEqual({ assistant: undefined, user: undefined });
    watchSends(links, [PAIRED]);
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
    watchSends(links, paired);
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
        "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.",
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
        workspaceLayout: { open, get: noTabs },
      } as never),
    ).rejects.toThrow(
      "www.reddit.com is not a Spacedock Review service this computer knows. " +
        "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.",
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
      workspaceLayout: { open, get: noTabs },
    } as never);
    expect(open).toHaveBeenCalledWith({ panelId: "review-panel" }, { placement: { type: "beside" } });
    // The fresh answer served this command only; chat cards wait for the watch.
    expect(links.isReviewLink(PAIRED_SHARE)).toBe(false);
  });
});

const MESSAGE =
  "other.example.test is not a Spacedock Review service this computer knows. " +
  "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.";
const sessionsFile = () => join(state.dir, "paseo-spacedock-review", "sessions.json");
async function writeSessions(sessions: Record<string, unknown>) {
  await mkdir(join(state.dir, "paseo-spacedock-review"), { recursive: true });
  await writeFile(sessionsFile(), JSON.stringify(sessions));
}

describe("a review the service redirects keeps the link that was opened", () => {
  // relay.example.test (paired) redirects review abc123 to other.example.test (not paired).
  const DEST = OTHER_SHARE;
  function redirecting() {
    return mockFetch((call) => {
      if (call.url === PAIRED_SHARE) return json({ redirect: "https://other.example.test/" });
      return (call.body as { action?: string }).action === "enter"
        ? json(enterAnswer(), { cookies: [roomCookie()] })
        : json({ resultId: "result:1" });
    });
  }
  const comment = (shareUrl: string) => ({ shareUrl, briefingId: "briefing:abc123", quote: "q", body: "b", name: "" });

  /** Every entry point a link comes in by, each expected to refuse `url` with the plain message. */
  async function expectEveryEntryRefuses(url: string, message: string) {
    const relay = await import("../server/relay");
    const { listHome } = await import("../server/home");
    const { showReviewTool } = await import("../server/card-tool");
    const links = await import("../client/links");
    await expect(relay.openReview(url)).rejects.toThrow(message);
    await expect(relay.postComment(comment(url))).rejects.toThrow(message);
    expect(await showReviewTool.execute({ url }, { agent: { id: "a1" } } as never)).toEqual({
      isError: true,
      text: message,
    });
    expect((await listHome()).rows.map((r) => r.shareUrl)).not.toContain(url);
    const open = vi.fn();
    await expect(
      links.reviewCommand("review-panel").onSubmit({
        args: url,
        rpc: async () => ({ paired: await relay.pairedOrigins() }),
        workspace: { id: "w1", directory: "/tmp/w" },
        workspaceLayout: { open, get: noTabs },
      } as never),
    ).rejects.toThrow(message);
    expect(open).not.toHaveBeenCalled();
    watchSends(links, await relay.pairedOrigins());
    expect(links.isReviewLink(url)).toBe(false);
    expect(links.reviewLinkTransformers[0].transform({ item: { type: "assistant_message", text: url } as never, phase: "complete" })).toBeUndefined();
  }

  it("refuses the redirect destination as a link of its own, at every entry point, with 0 fetches", async () => {
    await writeCredential(state.dir, PAIRED);
    vi.resetModules();
    const relay = await import("../server/relay");
    const calls = redirecting();
    const snap = await relay.openReview(PAIRED_SHARE);
    expect(snap.shareUrl).toBe(PAIRED_SHARE);
    expect(calls.map((c) => c.url)).toEqual([PAIRED_SHARE, DEST]);
    const before = calls.length;
    await expectEveryEntryRefuses(DEST, MESSAGE);
    // The only request after that is Home asking the paired service for this device's list.
    expect(calls.slice(before).map((c) => c.url)).toEqual([`${PAIRED}/api/briefings`]);
    expect(calls.filter((c) => c.url === DEST)).toHaveLength(1); // the redirect hop of the first open
  });

  it("reopens and takes comments under the opened link, with requests going to the destination", async () => {
    await writeCredential(state.dir, PAIRED);
    const { openReview, postComment } = await loadRelay();
    const calls = redirecting();
    await openReview(PAIRED_SHARE);
    const saved = JSON.parse(await readFile(sessionsFile(), "utf8")) as Record<string, unknown>;
    expect(Object.keys(saved)).toEqual([PAIRED_SHARE]);
    expect(saved[PAIRED_SHARE]).toMatchObject({ target: DEST });

    const before = calls.length;
    await expect(openReview(PAIRED_SHARE)).resolves.toMatchObject({ shareUrl: PAIRED_SHARE });
    await expect(postComment(comment(PAIRED_SHARE))).resolves.toEqual({ resultId: "result:1", as: "Quiet Otter" });
    const later = calls.slice(before);
    expect(later.length).toBe(3); // reopen, enter before the comment, the comment
    expect(later.every((c) => c.url === DEST && c.headers.origin === "https://other.example.test")).toBe(true);
    expect(later.every((c) => c.headers.cookie === "relay_room_session=cookie-1")).toBe(true);
  });

  it("refuses the review, with 0 new fetches, once its link's origin is unpaired", async () => {
    await writeCredential(state.dir, PAIRED);
    vi.resetModules();
    const relay = await import("../server/relay");
    const calls = redirecting();
    await relay.openReview(PAIRED_SHARE);
    await rm(join(rrDir(state.dir), `${encodeURIComponent(PAIRED)}.json`)); // `rr unpair`
    const before = calls.length;
    const unpaired = MESSAGE.replace("other.example.test", "relay.example.test");
    await expectEveryEntryRefuses(PAIRED_SHARE, unpaired);
    expect(calls).toHaveLength(before);
  });

  it("ignores sessions.json entries in an older shape", async () => {
    await writeSessions({
      // The previous build stored a redirected review under its destination, with the opened link as from.
      [DEST]: { cookie: "relay_room_session=old", csrf: "c", from: PAIRED_SHARE },
      // A target with another share id is not this review's.
      "https://review.spacedock.md/r/abc123": { cookie: "relay_room_session=old2", csrf: "c", target: "https://other.example.test/r/zzz" },
      // Not a session at all.
      "https://review.spacedock.md/r/junk": "nonsense",
    });
    vi.resetModules();
    const relay = await import("../server/relay");
    const calls = mockFetch(() => json(enterAnswer(), { cookies: [roomCookie()] }));
    // The destination is refused even though an entry names an allowed link.
    await expect(relay.openReview(DEST)).rejects.toThrow(MESSAGE);
    expect(calls).toHaveLength(0);
    // The malformed entry is dropped: the review is entered fresh at its own link, without the old cookie.
    await relay.openReview("https://review.spacedock.md/r/abc123");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://review.spacedock.md/r/abc123");
    expect(calls[0].headers.cookie).toBeUndefined();
    const saved = JSON.parse(await readFile(sessionsFile(), "utf8")) as Record<string, unknown>;
    expect(Object.keys(saved)).toEqual(["https://review.spacedock.md/r/abc123"]);
  });
});

describe("only regular files pair an origin", () => {
  it("ignores a folder named like a credential file", async () => {
    await mkdir(join(rrDir(state.dir), `${encodeURIComponent(PAIRED)}.json`), { recursive: true });
    const { openReview, pairedOrigins } = await loadRelay();
    expect(await pairedOrigins()).toEqual([]);
    const calls = mockFetch(() => json({}));
    await expect(openReview(PAIRED_SHARE)).rejects.toThrow(REFUSAL);
    expect(calls).toHaveLength(0);
  });
});

describe("the origins watch leaves no timer behind", () => {
  it("starts no timer when the subscriber leaves during the first event", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const { watchOrigins } = await import("../server/origins");
      const abort = new AbortController();
      await watchOrigins(async () => abort.abort(), abort.signal);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops its timer on an ordinary unsubscribe", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const { watchOrigins } = await import("../server/origins");
      const abort = new AbortController();
      await watchOrigins(async () => {}, abort.signal);
      expect(vi.getTimerCount()).toBe(1);
      abort.abort();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing for a subscriber that already left", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const { watchOrigins } = await import("../server/origins");
      const push = vi.fn(async () => {});
      const gone = new AbortController();
      gone.abort();
      await watchOrigins(push, gone.signal);
      expect(push).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a link the person types is checked with the daemon, not the client's copy", () => {
  // The client's copy says relay.example.test is paired; then `rr unpair` deletes its credential file.
  async function unpairedButCached() {
    await writeCredential(state.dir, PAIRED);
    vi.resetModules();
    const relay = await import("../server/relay");
    const links = await import("../client/links");
    watchSends(links, await relay.pairedOrigins());
    expect(links.isReviewLink(PAIRED_SHARE)).toBe(true);
    await rm(join(rrDir(state.dir), `${encodeURIComponent(PAIRED)}.json`));
    // What the review.origins RPC answers: the daemon's list now.
    const askDaemon = vi.fn(async () => ({ paired: await relay.pairedOrigins() }));
    return { links, askDaemon };
  }
  const UNPAIRED = MESSAGE.replace("other.example.test", "relay.example.test");

  it("`/review X` after unpairing opens no panel and shows the plain refusal", async () => {
    const { links, askDaemon } = await unpairedButCached();
    const calls = mockFetch(() => json({}));
    const open = vi.fn();
    await expect(
      links.reviewCommand("review-panel").onSubmit({
        args: PAIRED_SHARE,
        rpc: askDaemon,
        workspace: { id: "w1", directory: "/tmp/w" },
        workspaceLayout: { open, get: noTabs },
      } as never),
    ).rejects.toThrow(UNPAIRED);
    expect(askDaemon).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("Home's typed link after unpairing is refused with the plain message and opens nothing", async () => {
    const { links, askDaemon } = await unpairedButCached();
    const onOpen = vi.fn();
    // What Home's Open button does with the typed link.
    const result = await links.checkTypedLink(PAIRED_SHARE, askDaemon).then(
      () => (onOpen(PAIRED_SHARE), null),
      (error: Error) => error.message,
    );
    expect(result).toBe(UNPAIRED);
    expect(askDaemon).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("still opens a link that counts, after asking the daemon", async () => {
    await writeCredential(state.dir, PAIRED);
    const links = await loadClient();
    const askDaemon = vi.fn(async () => ({ paired: [PAIRED] }));
    await expect(links.checkTypedLink(PAIRED_SHARE, askDaemon)).resolves.toBeUndefined();
    const open = vi.fn();
    await links.reviewCommand("review-panel").onSubmit({
      args: "https://review.spacedock.md/r/abc123",
      rpc: askDaemon,
      workspace: { id: "w1", directory: "/tmp/w" },
      workspaceLayout: { open, get: noTabs },
    } as never);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the watch is the only writer of the chat list", () => {
  it("a late answer with the old list does not undo an unpair the watch sent", async () => {
    const links = await loadClient();
    // The chat list can be written by nothing but the watch.
    expect(Object.keys(links).filter((name) => /^set/.test(name))).toEqual([]);
    let onEvent: ((event: { paired: string[] }) => void) | undefined;
    links.watchPairedOrigins({
      subscribe: (_c: unknown, _i: unknown, handler: typeof onEvent) => {
        onEvent = handler;
        return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
      },
    } as never);
    onEvent?.({ paired: [PAIRED] });
    const text = `See ${PAIRED_SHARE}`;
    expect(transformBoth(links, text).assistant).toEqual(card("assistant", text, [PAIRED_SHARE]));

    // Home's list (and a typed-link check) asked before the unpair; its answer arrives after it.
    let answerLate: (value: { paired: string[] }) => void = () => {};
    const late = new Promise<{ paired: string[] }>((resolve) => (answerLate = resolve));
    const check = links.checkTypedLink(PAIRED_SHARE, () => late);
    onEvent?.({ paired: [] }); // the watch sends the unpair
    answerLate({ paired: [PAIRED] }); // the old list arrives late
    await expect(check).resolves.toBeUndefined(); // that answer served its own check only
    expect(links.isReviewLink(PAIRED_SHARE)).toBe(false);
    expect(transformBoth(links, text)).toEqual({ assistant: undefined, user: undefined });
  });
});

describe("a link the URL parser refuses", () => {
  const BAD = "https://example.test:65536/r/a";

  it("does not stop the message's valid review link from getting its card", async () => {
    const links = await loadClient();
    const text = `Broken ${BAD} and good ${PUBLIC_SHARE}`;
    expect(() => transformBoth(links, text)).not.toThrow();
    expect(transformBoth(links, text)).toEqual({
      assistant: card("assistant", text, [PUBLIC_SHARE]),
      user: card("user", text, [PUBLIC_SHARE]),
    });
  });

  it("is not a review link anywhere, and is refused plainly before any request", async () => {
    const links = await loadClient();
    expect(links.isReviewLink(BAD)).toBe(false);
    const { openReview } = await loadRelay();
    const calls = mockFetch(() => json({}));
    await expect(openReview(BAD)).rejects.toThrow(REFUSAL);
    expect(calls).toHaveLength(0);
  });
});

describe("the origins watch retries a failed push", () => {
  it("sends the change again on the next look after a push rejects once", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const { watchOrigins } = await import("../server/origins");
      const { ORIGINS_REFRESH_MS } = await import("../shared/review");
      const sent: string[][] = [];
      let failNext = false;
      const push = vi.fn(async (event: { paired: string[] }) => {
        if (failNext) {
          failNext = false;
          throw new Error("subscriber busy");
        }
        sent.push(event.paired);
      });
      const abort = new AbortController();
      await watchOrigins(push, abort.signal);
      expect(sent).toEqual([[]]);

      await writeCredential(state.dir, PAIRED);
      failNext = true;
      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS);
      await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(2), { timeout: 2000, interval: 10 });
      expect(sent).toEqual([[]]); // the push rejected

      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS);
      await vi.waitFor(() => expect(sent).toEqual([[], [PAIRED]]), { timeout: 2000, interval: 10 });

      // Once delivered, no repeat.
      await vi.advanceTimersByTimeAsync(ORIGINS_REFRESH_MS * 2);
      expect(push).toHaveBeenCalledTimes(3);
      abort.abort();
    } finally {
      vi.useRealTimers();
    }
  });
});
