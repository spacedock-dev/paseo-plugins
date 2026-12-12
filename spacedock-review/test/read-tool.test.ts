// spacedock_review_read: what an agent reads after the person presses I've responded. A scripted fetch
// plays the Review service; every link, name and credential here is demo data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("spacedock_review_read: errors come back as a message", () => {
  it("a link that is not a share link: no request", async () => {
    const calls = mockFetch(() => json({}));
    expect(await read("https://example.com/not-a-review")).toEqual({
      isError: true,
      text: "Could not read the review: That is not a Spacedock Review share link.",
    });
    expect(calls).toHaveLength(0);
  });

  it("a link on a server this computer does not know: no request", async () => {
    const calls = mockFetch(() => json({}));
    const result = await read("https://www.reddit.com/r/x");
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/^Could not read the review: www\.reddit\.com is not a Spacedock Review service/) });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [403, "briefing is revoked", "Link withdrawn. The sender has withdrawn this link. Ask them if you still need it."],
    [410, "briefing has expired", "Link expired. This link has expired. Ask the person who sent it for a new one."],
  ])("a %i '%s' link", async (status, wording, message) => {
    mockFetch(() => json({ error: wording }, { status }));
    expect(await read()).toEqual({ isError: true, text: `Could not read the review: ${message}` });
  });

  it("a service error", async () => {
    mockFetch(() => json({ error: "temporarily unavailable" }, { status: 503 }));
    expect(await read()).toMatchObject({ isError: true, text: expect.stringMatching(/^Could not read the review: Could not open the review: /) });
  });

  it("no network: a plain line, not the raw error", async () => {
    mockFetch(() => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND review.spacedock.md") });
    });
    expect(await read()).toEqual({
      isError: true,
      text: "Could not read the review: Spacedock Review could not be reached. Check the connection and try again.",
    });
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
