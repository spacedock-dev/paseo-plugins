// No credential may reach an error message, a returned value, the console or stdout/stderr: the
// rr device secret, the Room session cookie, or the Room CSRF token. Every value here is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Call, enterAnswer, json, mockFetch, ORIGIN, SHARE, tempState, writeCredential } from "./helpers";

const SECRET = "sec_TESTSECRETVALUE";
const DEVICE = "dev_TESTDEVICE";
const COOKIE_VALUE = "ck_TESTCOOKIEVALUE";
const CSRF = "csrf_TESTCSRFVALUE";
const SECRETS = [SECRET, COOKIE_VALUE, CSRF];

let state: Awaited<ReturnType<typeof tempState>>;
let output: string[];

beforeEach(async () => {
  state = await tempState();
  await writeCredential(state.dir, ORIGIN, { deviceId: DEVICE, secret: SECRET });
  output = [];
  const record = (...args: unknown[]) => {
    output.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(" "));
  };
  for (const level of ["log", "warn", "error", "info", "debug", "trace"] as const) {
    vi.spyOn(console, level).mockImplementation(record);
  }
  const write = (chunk: unknown) => {
    output.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(write as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(write as typeof process.stderr.write);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await state.cleanup();
});

/** Everything a request carried, echoed back the way a misbehaving server or proxy might. */
const echo = (call: Call) =>
  `${call.method} ${call.url}\n${Object.entries(call.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n${typeof call.body === "string" ? call.body : JSON.stringify(call.body ?? "")}`;

/** JSON whose letters, digits and underscores are all written as \u escapes: it decodes to `value`. */
const escapedJson = (value: unknown) =>
  JSON.stringify(value).replace(/[A-Za-z0-9_]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

type Mode =
  | "reject"
  | "echo-text"
  | "echo-json"
  | "escaped-json"
  | "malformed-json"
  | "echo-429"
  | "echo-retry-after"
  | "echo-status-text";

function failing(mode: Mode, call: Call): Response | Promise<Response> {
  switch (mode) {
    case "reject":
      return Promise.reject(new TypeError("fetch failed", { cause: new Error("ECONNRESET") }));
    case "echo-text":
      return new Response(echo(call), { status: 400 });
    case "echo-json":
      return json({ error: `refused: ${echo(call)}` }, { status: 403 });
    case "escaped-json":
      return new Response(escapedJson({ error: `refused: ${echo(call)}` }), { status: 400 });
    case "malformed-json":
      return new Response(`{"oops": ${JSON.stringify(echo(call))}`, { status: 200 });
    case "echo-429":
      return json({ error: echo(call) }, { status: 429, headers: { "retry-after": "5" } });
    case "echo-retry-after":
      return new Response("", { status: 429, headers: { "retry-after": echo(call).replace(/\n/g, " ").slice(0, 400) } });
    case "echo-status-text":
      return new Response("", { status: 502, statusText: echo(call).replace(/\n/g, " ").slice(0, 400) });
  }
}

const MODES: Mode[] = [
  "reject",
  "echo-text",
  "echo-json",
  "escaped-json",
  "malformed-json",
  "echo-429",
  "echo-retry-after",
  "echo-status-text",
];

/** A Room enter that succeeds and hands out the fake cookie and CSRF token. */
const goodEnter = () =>
  json(enterAnswer({ csrfToken: CSRF }), {
    cookies: [`relay_room_session=${COOKIE_VALUE}; Path=/; HttpOnly`],
  });

async function settle(promise: Promise<unknown>): Promise<string> {
  try {
    const value = await promise;
    return JSON.stringify(value) ?? "";
  } catch (error) {
    const e = error as Error & { cause?: unknown };
    return `${e?.message}\n${e?.stack}\n${String(e?.cause ?? "")}\n${JSON.stringify(e)}`;
  }
}

function expectClean(seen: string) {
  for (const text of [seen, ...output]) {
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  }
}

async function load() {
  vi.resetModules();
  return { relay: await import("../server/relay"), home: await import("../server/home") };
}

describe("credentials never leak", () => {
  it.each(MODES)("listHome with a failing device listing (%s)", async (mode) => {
    const { home } = await load();
    const calls = mockFetch((call) => failing(mode, call));
    const list = await home.listHome();
    expect(calls[0].headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(list.listError).not.toBeNull();
    expectClean(JSON.stringify(list));
  });

  it.each(MODES)("openReview when the publisher listing fails (%s)", async (mode) => {
    const { relay } = await load();
    const calls = mockFetch((call) => (call.method === "POST" ? goodEnter() : failing(mode, call)));
    expectClean(await settle(relay.openReview(SHARE)));
    expect(calls.some((c) => c.headers.authorization === `Bearer ${SECRET}`)).toBe(true);
  });

  it.each(MODES)("openReview when one result body fails (%s)", async (mode) => {
    const { relay } = await load();
    mockFetch((call) => {
      if (call.method === "POST") return goodEnter();
      if (call.url.endsWith("/results")) return json({ results: [{ resultId: "r1", receivedAt: "t" }] });
      return failing(mode, call);
    });
    expectClean(await settle(relay.openReview(SHARE)));
  });

  it.each(MODES)("openReview when a re-enter with a held cookie fails (%s)", async (mode) => {
    const { relay } = await load();
    mockFetch((call, i) => (i === 0 ? goodEnter() : call.method === "POST" ? failing(mode, call) : json({}, { status: 404 })));
    await relay.openReview(SHARE);
    expectClean(await settle(relay.openReview(SHARE)));
  });

  it.each(MODES)("postComment when the comment post fails (%s)", async (mode) => {
    const { relay } = await load();
    const calls = mockFetch((call) =>
      (call.body as { action?: string } | undefined)?.action === "enter" ? goodEnter() : failing(mode, call),
    );
    const seen = await settle(
      relay.postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: "Do it.", body: "Why?", name: "" }),
    );
    expect(calls.some((c) => c.headers["x-relay-room-csrf"] === CSRF)).toBe(true);
    expectClean(seen);
  });

  it.each(MODES)("postComment when setting the reviewer name fails (%s)", async (mode) => {
    const { relay } = await load();
    mockFetch((call) =>
      (call.body as { action?: string } | undefined)?.action === "enter" ? goodEnter() : failing(mode, call),
    );
    expectClean(
      await settle(
        relay.postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: "q", body: "b", name: "Ada" }),
      ),
    );
  });

  it("postComment when the CSRF retry also fails with an echo", async () => {
    const { relay } = await load();
    mockFetch((call) =>
      (call.body as { action?: string } | undefined)?.action === "enter"
        ? goodEnter()
        : json({ error: `invalid CSRF token ${echo(call)}` }, { status: 403 }),
    );
    const seen = await settle(
      relay.postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: "q", body: "b", name: "" }),
    );
    expect(seen).toContain("Review refused (403).");
    expect(seen).not.toContain("invalid CSRF token");
    expectClean(seen);
  });

  it("a successful open returns no credential", async () => {
    const { relay } = await load();
    mockFetch((call) => (call.method === "POST" ? goodEnter() : json({ results: [] })));
    expectClean(await settle(relay.openReview(SHARE)));
  });
});
