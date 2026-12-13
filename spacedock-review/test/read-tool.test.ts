// spacedock_review_read: what an agent reads after the person presses I've responded. A scripted fetch
// plays the Review service; every link, name and credential here is demo data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLISHER_INCOMPLETE, READ_FAILURES, readReviewTool } from "../server/card-tool";
import { enterAnswer, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  await state.cleanup();
});

// relay.ts keeps Room sessions in module state, so each test loads a fresh copy of the tool.
async function readTool() {
  vi.resetModules();
  return (await import("../server/card-tool")).readReviewTool;
}

type ToolResult = { text: string; isError?: boolean; structuredContent?: Record<string, unknown> };
async function read(url: string = SHARE): Promise<ToolResult> {
  const tool = await readTool();
  return (await tool.execute({ url }, { agent: { id: "a1" } } as never)) as ToolResult;
}

const entered = (overrides?: Record<string, unknown>, readFields?: Record<string, unknown>) =>
  json(enterAnswer(overrides, readFields), { cookies: [roomCookie("cookie-DEMO")] });

const results = `${ORIGIN}/api/briefing/briefing:abc123/results`;

/** A publisher read: the Room, then the device's result list and each result. */
function publisherRoom(listed: Array<{ resultId: string; owner?: true; body: unknown }>, room = entered()) {
  return mockFetch((call) => {
    if (call.method === "POST") return room.clone();
    if (call.url === results) {
      return json({
        results: listed.map(({ resultId, owner }, i) => ({ resultId, receivedAt: `2026-12-12T0${i + 1}:00:00Z`, ...(owner ? { owner } : {}) })),
      });
    }
    const hit = listed.find(({ resultId }) => call.url.endsWith(`/result/${resultId}/result.json`));
    return hit ? json(hit.body) : new Response("missing", { status: 404 });
  });
}

describe("spacedock_review_read: the current version", () => {
  it.each([1, 2])("returns version %i for a room serving that version", async (version) => {
    mockFetch(() => entered(undefined, { version }));
    const result = await read();
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ shareUrl: SHARE, version, documentName: "plan.md" });
    expect(JSON.parse(result.text)).toEqual(result.structuredContent);
  });

  it("reads the link without its fragment and makes one Room request", async () => {
    const calls = mockFetch(() => entered(undefined, { version: 2 }));
    const result = await read(`${SHARE}#decide`);
    expect(result.structuredContent).toMatchObject({ shareUrl: SHARE, version: 2 });
    expect(calls.map((c) => [c.method, c.url])).toEqual([["POST", SHARE]]);
  });
});

describe("spacedock_review_read: the decision", () => {
  it("an open review: no decision, not binding", async () => {
    mockFetch(() => entered());
    expect((await read()).structuredContent).toMatchObject({ decision: null, binding: false });
  });

  it("the owner's resolution, read as the publisher: binding, with its reason", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_DEMO", secret: "sec_DEMO" });
    publisherRoom([
      {
        resultId: "r1",
        owner: true,
        body: {
          annotations: [{ by: "person:Demo Owner", body: "Ship it", selectors: [{ type: "TextQuoteSelector", exact: "Do it." }] }],
          resolution: { decision: "approve", reason: "Looks right", by: "person:Demo Owner", at: "2026-12-12T01:30:00Z" },
        },
      },
    ]);
    const out = (await read()).structuredContent!;
    expect(out).toMatchObject({
      decision: { value: "approve", reason: "Looks right", by: "Demo Owner", at: "2026-12-12T01:30:00Z" },
      binding: true,
      commentSource: "publisher",
    });
  });

  it("the Room's current decision, read by anyone: binding", async () => {
    mockFetch(() => entered({ decided: { decision: "revise" } }));
    expect((await read()).structuredContent).toMatchObject({
      decision: { value: "revise", reason: null, by: null, at: null },
      binding: true,
      commentSource: "session",
    });
  });

  it("a resolution from someone who is not the owner: not a decision, not binding", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_DEMO", secret: "sec_DEMO" });
    publisherRoom([
      {
        resultId: "r1",
        body: {
          annotations: [{ by: "agent:demo-bot", body: "I approve", selectors: [{ type: "TextQuoteSelector", exact: "Plan" }] }],
          resolution: { decision: "approve", by: "agent:demo-bot" },
        },
      },
    ]);
    const out = (await read()).structuredContent!;
    expect(out).toMatchObject({ decision: null, binding: false, commentSource: "publisher" });
    // The comment itself is still reported.
    expect(out.comments).toEqual([{ authorKind: "agent", author: "demo-bot", quote: "Plan", body: "I approve", earlierVersion: false }]);
  });
});

describe("spacedock_review_read: the comments", () => {
  it("gives author kind, author, quote, body and earlierVersion only", async () => {
    mockFetch(() =>
      entered(undefined, {
        submissions: [
          {
            receivedAt: "2026-12-12T01:00:00Z",
            annotations: [
              { by: "person:Quiet Otter", body: "Why now?", anchor: { exact: "Do it." } },
              { by: "person:Quiet Otter", body: "Old point", quote: "Plan", earlierVersion: true },
            ],
          },
        ],
      }),
    );
    const out = (await read()).structuredContent!;
    expect(out.commentSource).toBe("session");
    expect(out.comments).toEqual([
      { authorKind: "person", author: "Quiet Otter", quote: "Do it.", body: "Why now?", earlierVersion: false },
      { authorKind: "person", author: "Quiet Otter", quote: "Plan", body: "Old point", earlierVersion: true },
    ]);
    expect(Object.keys(out).sort()).toEqual(
      ["binding", "commentSource", "comments", "decision", "documentName", "publishedAt", "question", "readWarning", "shareUrl", "version"],
    );
  });
});

// Review round 2, finding 4: the publisher listing carries no marker, so its false is not "current"
describe("spacedock_review_read: what earlierVersion false means", () => {
  it("says the publisher listing has no marker available", () => {
    expect(readReviewTool.description).toMatch(
      /earlierVersion: true marks one written on an earlier version; the publisher listing has no marker available, so false there does not mean current/,
    );
  });
});

// Review finding 4: the document types earlierVersion as the version a comment was written on, so a number
// marks an earlier version on both Room paths (this session's own comments, and peers' shared comments)
describe("spacedock_review_read: a numeric earlierVersion marks an earlier version", () => {
  const MARKERS: Array<[string, unknown, boolean]> = [
    ["version 1 on version 2", 1, true],
    ["version 3", 3, true],
    ["legacy true", true, true],
    ["absent", undefined, false],
    ["0", 0, false],
    ["a negative", -1, false],
    ["false", false, false],
    ["a string", "1", false],
  ];

  it.each(MARKERS)("this session's own comment, marker %s", async (_name, marker, earlier) => {
    mockFetch(() =>
      entered(undefined, {
        version: 2,
        submissions: [
          {
            receivedAt: "2026-12-12T01:00:00Z",
            annotations: [{ by: "person:Quiet Otter", body: "Old point", quote: "Plan", earlierVersion: marker }],
          },
        ],
      }),
    );
    const out = (await read()).structuredContent!;
    expect(out).toMatchObject({ version: 2, commentSource: "session" });
    expect(out.comments).toEqual([{ authorKind: "person", author: "Quiet Otter", quote: "Plan", body: "Old point", earlierVersion: earlier }]);
  });

  it.each(MARKERS)("a peer's shared comment, marker %s", async (_name, marker, earlier) => {
    const calls = mockFetch((call) =>
      (call.body as { action?: string }).action === "enter"
        ? entered(undefined, { version: 2, feedbackSharing: { peersAvailable: true } })
        : json({
            briefingId: "briefing:abc123",
            version: 2,
            feedback: [
              { id: "p1", by: "agent:helper", body: "Peer note", quote: "Plan", receivedAt: "2026-12-12T02:00:00Z", earlierVersion: marker },
            ],
            next: null,
          }),
    );
    const out = (await read()).structuredContent!;
    expect(calls[1].body).toEqual({ action: "reviewer-feedback", after: null });
    expect(out).toMatchObject({ version: 2, commentSource: "session" });
    expect(out.comments).toEqual([{ authorKind: "agent", author: "helper", quote: "Plan", body: "Peer note", earlierVersion: earlier }]);
  });
});

// Review finding 5: the publisher's list answers, but one listed response does not: the read says it is partial
describe("spacedock_review_read: a partial publisher read is flagged", () => {
  const owner = {
    resultId: "r1",
    owner: true as const,
    body: { annotations: [{ by: "person:Demo Owner", body: "Ship it", selectors: [{ type: "TextQuoteSelector", exact: "Do it." }] }] },
  };

  it("a complete read has no warning", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_DEMO", secret: "sec_DEMO" });
    publisherRoom([owner]);
    expect((await read()).structuredContent).toMatchObject({ commentSource: "publisher", readWarning: null });
  });

  it.each([
    ["answers 503", { status: 503 }],
    ["answers 404", { status: 404 }],
    ["is not a result object", { body: ["not", "a", "result"] }],
  ])("one listed response that %s: the fixed partial warning, and the rest still reported", async (_name, failing) => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_DEMO", secret: "sec_DEMO" });
    const resultsJson = `${ORIGIN}/api/briefing/briefing:abc123/result/r2/result.json`;
    const room = entered();
    mockFetch((call) => {
      if (call.method === "POST") return room.clone();
      if (call.url === results) {
        return json({
          results: [
            { resultId: "r1", receivedAt: "2026-12-12T01:00:00Z", owner: true },
            { resultId: "r2", receivedAt: "2026-12-12T02:00:00Z" },
          ],
        });
      }
      if (call.url.endsWith("/result/r1/result.json")) return json(owner.body);
      if (call.url === resultsJson) {
        return "status" in failing ? json({ error: "unavailable" }, { status: failing.status }) : json(failing.body);
      }
      return new Response("missing", { status: 404 });
    });
    const result = await read();
    const out = result.structuredContent!;
    expect(out).toMatchObject({ commentSource: "publisher", readWarning: PUBLISHER_INCOMPLETE });
    expect(out.comments).toEqual([{ authorKind: "owner", author: "Demo Owner", quote: "Do it.", body: "Ship it", earlierVersion: false }]);
    expect(JSON.parse(result.text).readWarning).toBe(PUBLISHER_INCOMPLETE);
  });

  it("the warning is a fixed text that tells the agent to report partial results", () => {
    expect(PUBLISHER_INCOMPLETE).toMatch(/partial/);
    expect(PUBLISHER_INCOMPLETE).not.toMatch(/\d{3}|http|\$\{/);
  });
});

describe("spacedock_review_read: each kind of failure has one fixed text", () => {
  it("a link that is not a share link: bad link, no request", async () => {
    const calls = mockFetch(() => json({}));
    expect(await read("https://example.com/not-a-review")).toEqual({ isError: true, text: READ_FAILURES["bad-link"] });
    expect(calls).toHaveLength(0);
  });

  it.each(["room not found", "briefing not found"])("a 404 '%s': bad link", async (wording) => {
    mockFetch(() => json({ error: wording }, { status: 404 }));
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES["bad-link"] });
  });

  it("a link on a server this computer does not know: unknown server, no request", async () => {
    const calls = mockFetch(() => json({}));
    expect(await read("https://www.reddit.com/r/x")).toEqual({ isError: true, text: READ_FAILURES["unknown-server"] });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [403, "briefing is revoked"],
    [410, "briefing has expired"],
    [403, "room is disabled"],
  ])("a %i '%s' link: revoked or expired", async (status, wording) => {
    mockFetch(() => json({ error: wording }, { status }));
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES["revoked-or-expired"] });
  });

  it("a 429 with no Retry-After: rate limited, no wait", async () => {
    mockFetch(() => json({ error: "slow down" }, { status: 429 }));
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES["rate-limited"] });
  });

  it.each(["120", " 30 ", "0", "3600", "soon", "Wed, 21 Oct 2026 07:28:00 GMT", "99999", "-5", "1.5", "5, 6", "0x10"])(
    "a 429 with Retry-After %j: the fixed rate-limited text, never a wait",
    async (header) => {
      mockFetch(() => json({ error: "slow down" }, { status: 429, headers: { "retry-after": header } }));
      expect(await read()).toEqual({ isError: true, text: READ_FAILURES["rate-limited"] });
    },
  );

  it("the hourly entry limit with a Retry-After: the fixed rate-limited text, never a wait", async () => {
    mockFetch(() => json({ error: "hourly Room entry limit for this network reached" }, { status: 429, headers: { "retry-after": "120" } }));
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES["rate-limited"] });
  });

  it.each([
    ["a 503", () => json({ error: "temporarily unavailable" }, { status: 503 })],
    ["a 400 with its own wording", () => json({ error: "something the server says" }, { status: 400 })],
    ["a body that is not JSON", () => new Response("{not json", { status: 200 })],
  ])("%s: service error, none of the server's words", async (_name, answer) => {
    mockFetch(answer);
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES.service });
  });

  it("an HTTP redirect: service error", async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES.service });
  });

  it("no network: no connection, not the raw error", async () => {
    mockFetch(() => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND review.spacedock.md") });
    });
    expect(await read()).toEqual({ isError: true, text: READ_FAILURES["no-connection"] });
  });

  it("every fixed text names no server, header or credential", () => {
    for (const text of Object.values(READ_FAILURES)) expect(text).toMatch(/^Could not read the review: [^{}$]+$/);
  });
});

/** JSON whose letters, digits and underscores are all written as \u escapes: it decodes to `value`. */
const escapedJson = (value: unknown) =>
  JSON.stringify(value).replace(/[A-Za-z0-9_]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

describe("spacedock_review_read: a held session cookie never comes back in an error", () => {
  const COOKIE = "ck_SYNTHETICSECRET";

  /** Enters once, so the cookie is held, then answers every later request with `fail`. */
  async function readAfterHeldSession(fail: () => Response): Promise<ToolResult> {
    const tool = await readTool();
    const calls = mockFetch((_call, i) => (i === 0 ? json(enterAnswer(), { cookies: [roomCookie(COOKIE)] }) : fail()));
    await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never);
    const failed = (await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never)) as ToolResult;
    // The second read really sent the held cookie, so a server could echo it.
    expect(calls[calls.length - 1].headers.cookie).toContain(COOKIE);
    return failed;
  }

  it("a 429 whose Retry-After is an all-digit cookie", async () => {
    const digits = "1234";
    const tool = await readTool();
    const calls = mockFetch((_call, i) =>
      i === 0
        ? json(enterAnswer(), { cookies: [roomCookie(digits)] })
        : json({ error: "slow down" }, { status: 429, headers: { "retry-after": digits } }),
    );
    await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never);
    const failed = (await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never)) as ToolResult;
    expect(calls[calls.length - 1].headers.cookie).toBe(`relay_room_session=${digits}`);
    expect(failed).toEqual({ isError: true, text: READ_FAILURES["rate-limited"] });
    expect(failed.text).not.toContain(digits);
  });

  it("a 429 whose Retry-After echoes the cookie", async () => {
    const failed = await readAfterHeldSession(() =>
      json({ error: "slow down" }, { status: 429, headers: { "retry-after": `5 relay_room_session=${COOKIE}` } }),
    );
    expect(failed).toEqual({ isError: true, text: READ_FAILURES["rate-limited"] });
    expect(failed.text).not.toContain(COOKIE);
  });

  it.each([400, 403, 429, 500])("a %i whose JSON error carries the cookie escaped", async (status) => {
    const failed = await readAfterHeldSession(
      () => new Response(escapedJson({ error: `bad session relay_room_session=${COOKIE}` }), { status }),
    );
    expect(failed.isError).toBe(true);
    expect(failed.text).not.toContain(COOKIE);
    expect(failed.text).not.toContain("relay_room_session");
  });
});

describe("spacedock_review_read: no secrets in what it returns", () => {
  it("leaves out the device secret, the session cookie and the CSRF token", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_DEMO", secret: "sec_DEMO" });
    publisherRoom(
      [{ resultId: "r1", owner: true, body: { annotations: [{ by: "person:Demo Owner", body: "Fine" }], resolution: { decision: "approve" } } }],
      entered({ csrfToken: "csrf-DEMO" }),
    );
    const first = await read();
    expect(first.structuredContent).toMatchObject({ binding: true });
    for (const text of [first.text, JSON.stringify(first.structuredContent)]) {
      for (const secret of ["sec_DEMO", "dev_DEMO", "cookie-DEMO", "relay_room_session", "csrf-DEMO", "Bearer", "briefing:abc123"]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it("an error after a held session does not echo it", async () => {
    const tool = await readTool();
    let n = 0;
    mockFetch(() => (n++ === 0 ? entered() : json({ error: "bad session relay_room_session=cookie-DEMO" }, { status: 500 })));
    await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never);
    const failed = (await tool.execute({ url: SHARE }, { agent: { id: "a1" } } as never)) as ToolResult;
    expect(failed.isError).toBe(true);
    expect(failed.text).not.toContain("cookie-DEMO");
  });
});
