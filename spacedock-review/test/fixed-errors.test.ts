// A failed read or comment is told only in fixed words, chosen by the kind of failure: on the agent's
// spacedock_review_read and on the panel's review.open and review.comment RPCs. A scripted fetch plays the
// Review service; every link, name and cookie here is synthetic.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAnswer, json, mockFetch, SHARE, roomCookie, tempState } from "./helpers";

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await state.cleanup();
});

type Handler = (input: unknown, context: unknown) => unknown;
type ToolResult = { text: string; isError?: boolean };

/** A fresh copy of the plugin (relay.ts keeps Room sessions in module state), with its RPCs and read tool. */
async function plugin() {
  vi.resetModules();
  const handlers = new Map<string, Handler>();
  const { default: contribute } = await import("../index.server");
  contribute({ handle: (c: { name: string }, h: Handler) => handlers.set(c.name, h), addHook: () => {} } as never);
  const tool = await import("../server/card-tool");
  const relay = await import("../server/relay");
  const rpc = (name: string, input: unknown) => Promise.resolve(handlers.get(name)!(input, {}));
  /** The message a failed RPC carries, as the panel shows it. */
  const rpcError = (name: string, input: unknown) =>
    rpc(name, input).then(
      () => "no error",
      (error: unknown) => {
        expect(Object.getPrototypeOf(error)).toBe(Error.prototype);
        return (error as Error).message;
      },
    );
  const read = async (url = SHARE) => (await tool.readReviewTool.execute({ url }, { agent: { id: "a1" } } as never)) as ToolResult;
  const open = (shareUrl = SHARE) => rpcError("review.open", { shareUrl });
  const comment = (input: Partial<{ body: string; quote: string; briefingId: string }> = {}) =>
    rpcError("review.comment", { shareUrl: SHARE, briefingId: "briefing:abc123", quote: "Do it.", body: "Why?", name: "", ...input });
  return { read, open, comment, READ_FAILURES: tool.READ_FAILURES, relay };
}

/** JSON whose letters, digits and underscores are all written as \u escapes: it decodes to `value`. */
const escapedJson = (value: unknown) =>
  JSON.stringify(value).replace(/[A-Za-z0-9_]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const entered = (cookie = "ck_DEMO") => json(enterAnswer(), { cookies: [roomCookie(cookie)] });

describe("the verifier's two probes: the secret is absent on every surface", () => {
  it("an all-digit cookie echoed as Retry-After reaches neither the read tool nor the panel", async () => {
    const digits = "1234";
    const p = await plugin();
    const calls = mockFetch((_call, i) =>
      i === 0 ? entered(digits) : json({ error: "slow down" }, { status: 429, headers: { "retry-after": digits } }),
    );
    expect((await p.read()).isError).toBeUndefined();
    const read = await p.read();
    expect(calls[1].headers.cookie).toBe(`relay_room_session=${digits}`);
    const opened = await p.open();
    expect(calls[2].headers.cookie).toBe(`relay_room_session=${digits}`);
    expect(read).toEqual({ isError: true, text: p.READ_FAILURES["rate-limited"] });
    expect(opened).toBe(p.READ_FAILURES["rate-limited"]);
    for (const text of [read.text, opened]) expect(text).not.toMatch(/\d/);
  });

  it("a nested, Unicode-escaped cookie in an error object reaches neither the read tool nor the panel", async () => {
    const cookie = "ck_SYNTHETICSECRET";
    const nested = () =>
      new Response(escapedJson({ error: { detail: { session: `relay_room_session=${cookie}` } } }), { status: 400 });
    const p = await plugin();
    const calls = mockFetch((_call, i) => (i === 0 ? entered(cookie) : nested()));
    await p.read();
    const read = await p.read();
    const opened = await p.open();
    const commented = await p.comment();
    for (const call of calls.slice(1)) expect(call.headers.cookie).toBe(`relay_room_session=${cookie}`);
    expect(read).toEqual({ isError: true, text: p.READ_FAILURES.service });
    expect(opened).toBe(p.READ_FAILURES.service);
    expect(commented).toBe(`Could not send the comment: ${p.relay.FAILURE_REASONS.service}`);
    for (const text of [read.text, opened, commented]) {
      expect(text).not.toContain(cookie);
      // No backslash, so nothing in the text can decode to the cookie either.
      expect(text).not.toContain("\\");
    }
  });
});

describe("every kind of failure has its fixed text on both surfaces", () => {
  const cases: Array<[kind: string, answer: () => Response | Promise<Response>]> = [
    ["rate-limited", () => json({ error: "slow down" }, { status: 429, headers: { "retry-after": "30" } })],
    ["service", () => json({ error: "something the server says" }, { status: 503 })],
    ["service", () => json({ error: "something the server says" }, { status: 400 })],
    ["service", () => new Response("{not json", { status: 200 })],
    ["service", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })],
    ["no-connection", () => Promise.reject(new TypeError("fetch failed", { cause: new Error("ENOTFOUND") }))],
  ];

  it.each(cases)("%s: the read tool and review.open give the same fixed text", async (kind, answer) => {
    const p = await plugin();
    mockFetch(answer);
    const text = p.READ_FAILURES[kind as keyof typeof p.READ_FAILURES];
    expect(await p.read()).toEqual({ isError: true, text });
    expect(await p.open()).toBe(text);
  });

  it.each([
    ["bad-link", "https://example.com/not-a-review"],
    ["unknown-server", "https://www.reddit.com/r/x"],
  ] as const)("%s: no request, and the same fixed text on both surfaces", async (kind, url) => {
    const p = await plugin();
    const calls = mockFetch(() => json({}));
    expect(await p.read(url)).toEqual({ isError: true, text: p.READ_FAILURES[kind] });
    expect(await p.open(url)).toBe(p.READ_FAILURES[kind]);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [404, "room not found", "bad-link", "Link not found"],
    [410, "briefing has expired", "revoked-or-expired", "Link expired"],
    [403, "briefing is revoked", "revoked-or-expired", "Link withdrawn"],
    [403, "room is disabled", "revoked-or-expired", "Reviews closed"],
    [429, "hourly Room entry limit for this network reached", "rate-limited", "Too many visitors"],
  ] as const)("a %i '%s': the read tool's %s text; the panel names it as Review Web does", async (status, wording, kind, label) => {
    const p = await plugin();
    const { refusalOfMessage } = await import("../shared/review");
    mockFetch(() => json({ error: wording }, { status, headers: { "retry-after": "120" } }));
    expect(await p.read()).toEqual({ isError: true, text: p.READ_FAILURES[kind] });
    const opened = await p.open();
    expect(refusalOfMessage(opened)?.label).toBe(label);
    expect(opened).not.toMatch(/\d/);
  });

  it.each([
    ["rate-limited", () => json({ error: "slow down" }, { status: 429, headers: { "retry-after": "30" } })],
    ["service", () => json({ error: "session revoked" }, { status: 401 })],
    ["service", () => json({ error: "invalid CSRF token" }, { status: 403 })],
    ["no-connection", () => Promise.reject(new TypeError("fetch failed"))],
  ] as const)("a comment refused as %s: its fixed text in the panel", async (kind, answer) => {
    const p = await plugin();
    mockFetch((call) => ((call.body as { action?: string }).action === "enter" ? entered() : answer()));
    expect(await p.comment()).toBe(`Could not send the comment: ${p.relay.FAILURE_REASONS[kind]}`);
  });

  it.each([
    [{ body: "  " }, "write-first"],
    [{ quote: "" }, "needs-quote"],
    [{ quote: "x".repeat(4001) }, "quote-too-long"],
    [{ briefingId: "briefing:older" }, "newer-version"],
  ] as const)("a comment the plugin stops itself (%j): its own notice", async (input, notice) => {
    const p = await plugin();
    mockFetch(() => entered());
    expect(await p.comment(input)).toBe(p.relay.NOTICES[notice]);
  });

  it("every fixed text is plain words: no server, header, number or credential", async () => {
    const p = await plugin();
    for (const text of [...Object.values(p.READ_FAILURES), ...Object.values(p.relay.FAILURE_REASONS)]) {
      expect(text).toMatch(/^[A-Za-z .,:']+$/);
    }
  });
});
