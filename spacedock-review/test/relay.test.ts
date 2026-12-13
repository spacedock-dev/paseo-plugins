import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reviewSnapshot } from "../shared/review";
import { ANIMATED, CHART, PHOTO, wireImage } from "./fixtures/panel-images";
import { enterAnswer, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

// relay.ts caches Room sessions in module state, so each test loads a fresh copy.
async function load() {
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

const entered = (overrides?: Record<string, unknown>, read?: Record<string, unknown>, cookie = "cookie-1") =>
  json(enterAnswer(overrides, read), { cookies: [roomCookie(cookie)] });

describe("openReview (Room side)", () => {
  it("passes the review's images through with the document, and only what the panel can draw", async () => {
    const { openReview } = await load();
    mockFetch(() =>
      entered(undefined, {
        images: [
          wireImage(CHART, 1),
          wireImage(PHOTO, 2),
          { ...wireImage(CHART, 3), uri: "images/vector.svg", mediaType: "image/svg+xml" },
          { ...wireImage(CHART, 4), uri: "images/no-size.png", width: 0 },
          { ...wireImage(CHART, 5), uri: "images/not-base64.png", bytes: 'x" onerror="' },
          { ...wireImage(CHART, 6), uri: "" },
          null,
        ],
      }),
    );
    const snap = await openReview(SHARE);
    // Only the fields the panel draws from: no artifact id or revision.
    expect(snap.images).toEqual([CHART, PHOTO]);
    expect(reviewSnapshot.parse(snap).images).toEqual([CHART, PHOTO]);
  });

  it("passes a PNG, a JPEG and a GIF through in order, with the GIF's bytes unchanged", async () => {
    const { openReview } = await load();
    mockFetch(() => entered(undefined, { images: [wireImage(CHART, 1), wireImage(PHOTO, 2), wireImage(ANIMATED, 3)] }));
    const snap = await openReview(SHARE);
    expect(snap.images).toEqual([CHART, PHOTO, ANIMATED]);
    expect(reviewSnapshot.parse(snap).images).toEqual([CHART, PHOTO, ANIMATED]);
  });

  it("still drops an unsupported media type quietly, keeping the others in order", async () => {
    const { openReview } = await load();
    mockFetch(() =>
      entered(undefined, {
        images: [
          wireImage(CHART, 1),
          { ...wireImage(CHART, 2), uri: "images/vector.svg", mediaType: "image/svg+xml" },
          { ...wireImage(ANIMATED, 3), uri: "images/anim.webp", mediaType: "image/webp" },
          wireImage(ANIMATED, 4),
        ],
      }),
    );
    const snap = await openReview(SHARE);
    expect(snap.images).toEqual([CHART, ANIMATED]);
  });

  it("names no images when every entry is an unsupported type", async () => {
    const { openReview } = await load();
    mockFetch(() => entered(undefined, { images: [{ ...wireImage(CHART, 1), mediaType: "image/svg+xml" }] }));
    expect("images" in (await openReview(SHARE))).toBe(false);
  });

  it("takes at most eight images, and names none when the read has none", async () => {
    const { openReview } = await load();
    const many = Array.from({ length: 10 }, (_, i) => ({ ...wireImage(PHOTO, i), uri: `images/p${i}.jpg` }));
    mockFetch((_call, index) => (index === 0 ? entered(undefined, { images: many }) : entered()));
    expect((await openReview(SHARE)).images?.map((image) => image.uri)).toEqual(many.slice(0, 8).map((image) => image.uri));
    const none = await openReview(SHARE);
    expect("images" in none).toBe(false);
    expect(reviewSnapshot.parse(none).images).toBeUndefined();
  });

  it("enters the Room and returns the document with this session's comments", async () => {
    const { openReview } = await load();
    const calls = mockFetch(() =>
      entered(undefined, {
        submissions: [
          {
            receivedAt: "2026-12-01T11:00:00Z",
            annotations: [{ by: "person:Quiet Otter", body: "Why now?", anchor: { exact: "Do it." } }],
          },
        ],
      }),
    );
    const snap = await openReview(`${SHARE}#comment-3`);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: SHARE, method: "POST", body: { action: "enter" } });
    expect(calls[0].headers.origin).toBe(ORIGIN);
    expect(calls[0].headers.cookie).toBeUndefined();
    expect(snap).toMatchObject({
      shareUrl: SHARE,
      briefingId: "briefing:abc123",
      version: 2,
      question: "Ship the plan?",
      documentName: "plan.md",
      document: "# Plan\n\nDo it.",
      reviewerName: "Quiet Otter",
      publisherAccess: false,
      commentSource: "session",
      decision: null,
    });
    expect(snap.comments).toEqual([
      {
        id: null,
        author: "Quiet Otter",
        authorKind: "person",
        body: "Why now?",
        quote: "Do it.",
        receivedAt: "2026-12-01T11:00:00Z",
        earlierVersion: false,
        mine: true,
      },
    ]);
    const file = join(state.dir, "paseo-spacedock-review", "sessions.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      [SHARE]: { cookie: "relay_room_session=cookie-1", csrf: "csrf-1" },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("sends the held session cookie on the next enter", async () => {
    const { openReview } = await load();
    const calls = mockFetch((_, i) => (i === 0 ? entered() : json(enterAnswer())));
    await openReview(SHARE);
    await openReview(SHARE);
    expect(calls[1].headers.cookie).toBe("relay_room_session=cookie-1");
  });

  it("rejects a link that is not a share link without fetching", async () => {
    const { openReview, ReviewError } = await load();
    const calls = mockFetch(() => json({}));
    await expect(openReview("https://evil.example/x/abc")).rejects.toBeInstanceOf(ReviewError);
    expect(calls).toHaveLength(0);
  });

  it("reports a 429 as rate limited, with neither its text nor its retry-after", async () => {
    const { openReview } = await load();
    mockFetch(() => json({ error: "Too many sessions" }, { status: 429, headers: { "retry-after": "30" } }));
    const error = (await openReview(SHARE).catch((e: unknown) => e)) as Error & { kind: string };
    expect(error.kind).toBe("rate-limited");
    expect(error.message).toBe("Review refused a new session.");
  });

  it.each([
    [410, "briefing has expired", "Link expired. This link has expired. Ask the person who sent it for a new one."],
    [403, "briefing is revoked", "Link withdrawn. The sender has withdrawn this link. Ask them if you still need it."],
    [403, "room is disabled", "Reviews closed. Reviews on this link have been closed. Ask the person who sent it."],
    [
      404,
      "room not found",
      "Link not found. This link doesn't lead to a review. Check that you copied all of it, or ask the person who sent it.",
    ],
  ])("names a %i '%s' refusal the way Review Web does", async (status, wording, message) => {
    const { openReview } = await load();
    mockFetch(() => json({ error: wording }, { status }));
    await expect(openReview(SHARE)).rejects.toThrow(message);
  });

  it("keeps a 5xx retryable even when another field names a refusal", async () => {
    const { openReview } = await load();
    mockFetch(() => json({ error: "temporarily unavailable", context: "room not found" }, { status: 503 }));
    const error = (await openReview(SHARE).catch((e: unknown) => e)) as Error & { refusal: unknown };
    expect(error.message).toBe("Could not open the review (503).");
    expect(error.refusal).toBeNull();
  });

  it("reads a refusal only from the error field", async () => {
    const { openReview } = await load();
    mockFetch(() => json({ detail: "room is disabled" }, { status: 403 }));
    const error = (await openReview(SHARE).catch((e: unknown) => e)) as Error & { refusal: unknown };
    expect(error.message).toBe("Could not open the review (403).");
    expect(error.refusal).toBeNull();
  });

  it("keeps an error that only contains a refusal's wording generic and retryable", async () => {
    const { openReview } = await load();
    const { refusalOfMessage } = await import("../shared/review");
    mockFetch(() => json({ error: "previous room not found; retry" }, { status: 409 }));
    const error = (await openReview(SHARE).catch((e: unknown) => e)) as Error & { refusal: unknown };
    expect(error.message).toBe("Could not open the review (409).");
    expect(error.refusal).toBeNull();
    expect(refusalOfMessage(error.message)).toBeNull();
  });

  it("returns the document's SHA-256 for the Rev fact", async () => {
    const { openReview } = await load();
    mockFetch(() => entered());
    expect((await openReview(SHARE)).artifactSha256).toBe("0b98f82" + "a".repeat(57));
  });

  it("reports a non-2xx answer by its status only, never its text", async () => {
    const { openReview, ReviewError } = await load();
    mockFetch(() => new Response("gone for good", { status: 410, statusText: "Gone" }));
    const error = await openReview(SHARE).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewError);
    expect((error as Error).message).toBe("Could not open the review (410).");
  });

  it("leaves the status text out", async () => {
    const { openReview } = await load();
    mockFetch(() => new Response("", { status: 500, statusText: "Internal Server Error" }));
    await expect(openReview(SHARE)).rejects.toThrow(/^Could not open the review \(500\)\.$/);
  });

  it("follows one redirect to another origin", async () => {
    const { openReview } = await load();
    const calls = mockFetch((_, i) =>
      i === 0 ? json({ redirect: "https://other.example/anything" }) : entered(),
    );
    const snap = await openReview(SHARE);
    expect(calls.map((c) => c.url)).toEqual([SHARE, "https://other.example/r/share_ONE"]);
    expect(calls[1].headers.origin).toBe("https://other.example");
    // The review keeps the link that was opened; the redirect target is only where its Room is.
    expect(snap.shareUrl).toBe(SHARE);
  });

  it("refuses a second redirect", async () => {
    const { openReview } = await load();
    mockFetch(() => json({ redirect: "https://other.example/" }));
    await expect(openReview(SHARE)).rejects.toThrow("Review redirected more than once.");
  });

  it("fails when the Room starts no session", async () => {
    const { openReview } = await load();
    mockFetch(() => json(enterAnswer()));
    await expect(openReview(SHARE)).rejects.toThrow("Review did not start a session.");
  });

  it("fails when the answer has no document", async () => {
    const { openReview } = await load();
    mockFetch(() => json({ ...enterAnswer(), read: undefined }, { cookies: [roomCookie()] }));
    await expect(openReview(SHARE)).rejects.toThrow("Review answered without the document.");
  });

  it("adds peer comments when the Room shares them", async () => {
    const { openReview } = await load();
    const calls = mockFetch((call) => {
      if ((call.body as { action?: string }).action === "enter") {
        return entered(undefined, { feedbackSharing: { peersAvailable: true } });
      }
      return json({
        feedback: [
          { id: "a1", by: "agent:helper", body: "Peer note", quote: "Plan", receivedAt: "2026-12-01T12:00:00Z" },
          { id: "a2", by: "person:Quiet Otter", body: "mine", mine: true },
        ],
      });
    });
    const snap = await openReview(SHARE);
    expect(calls[1].headers["x-relay-room-csrf"]).toBe("csrf-1");
    expect(calls[1].body).toEqual({ action: "reviewer-feedback", after: null });
    expect(snap.comments.map((c) => [c.author, c.authorKind, c.body, c.mine])).toEqual([
      ["helper", "agent", "Peer note", false],
    ]);
  });

  it("keeps the reader's comments when peer feedback fails", async () => {
    const { openReview } = await load();
    mockFetch((call) =>
      (call.body as { action?: string }).action === "enter"
        ? entered(undefined, { feedbackSharing: { peersAvailable: true } })
        : json({ error: "nope" }, { status: 500 }),
    );
    await expect(openReview(SHARE)).resolves.toMatchObject({ comments: [] });
  });
});

describe("openReview (publisher side)", () => {
  const results = (base: string) => `${ORIGIN}/api/briefing/${base}`;

  it("lists every comment with the device credential and dedupes this session's own", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1", secret: "sec_1" });
    const { openReview } = await load();
    const calls = mockFetch((call) => {
      if (call.method === "POST") {
        return entered(undefined, {
          submissions: [
            {
              receivedAt: "2026-12-01T11:00:00Z",
              annotations: [
                { by: "person:Quiet Otter", body: "Why now?", quote: "Do it." },
                { by: "person:Quiet Otter", body: "Not listed yet", quote: "Plan" },
              ],
            },
          ],
        });
      }
      if (call.url === `${results("briefing:abc123")}/results`) {
        return json({
          results: [
            { resultId: "r1", receivedAt: "2026-12-01T11:00:00Z" },
            { resultId: "r/2", receivedAt: "2026-12-01T12:00:00Z", owner: true },
            { resultId: "r3", receivedAt: "2026-12-01T13:00:00Z" },
          ],
        });
      }
      if (call.url.endsWith("/result/r1/result.json")) {
        return json({
          annotations: [
            {
              id: "annotation:1",
              by: "person:Quiet Otter",
              body: "Why now?",
              selectors: [{ type: "TextQuoteSelector", exact: "Do it." }],
            },
          ],
        });
      }
      if (call.url.endsWith("/result/r%2F2/result.json")) {
        return json({
          annotations: [{ id: "annotation:2", by: "person:Owner", body: "Fine" }],
          resolution: { decision: "approved", reason: "ok", by: "person:Owner", at: "2026-12-01T12:30:00Z" },
        });
      }
      return new Response("missing", { status: 404 });
    });
    const snap = await openReview(SHARE);
    const gets = calls.filter((c) => c.method === "GET");
    expect(gets.every((c) => c.headers.authorization === "Bearer sec_1" && c.headers["x-subspace-device"] === "dev_1"))
      .toBe(true);
    expect(snap.publisherAccess).toBe(true);
    expect(snap.commentSource).toBe("publisher");
    expect(snap.comments.map((c) => [c.id, c.author, c.authorKind, c.body, c.mine])).toEqual([
      ["annotation:1", "Quiet Otter", "person", "Why now?", true],
      [null, "Quiet Otter", "person", "Not listed yet", true],
      ["annotation:2", "Owner", "owner", "Fine", false],
    ]);
    expect(snap.decision).toEqual({ decision: "approved", reason: "ok", by: "Owner", at: "2026-12-01T12:30:00Z" });
  });

  it("does not take a non-owner resolution as the decision; the Room's stands", async () => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await load();
    mockFetch((call) => {
      if (call.method === "POST") return entered({ decided: { decision: "changes" } });
      if (call.url.endsWith("/results")) return json({ results: [{ resultId: "r1", receivedAt: "t" }] });
      return json({ resolution: { decision: "approved" } });
    });
    const snap = await openReview(SHARE);
    expect(snap.decision).toEqual({ decision: "changes", reason: null, by: null, at: null });
  });

  it.each(["briefing:../../admin", "brief:abc", "briefing:abc/def", "briefing:", "briefing:a b"])(
    "never sends the device credential for briefing id %j",
    async (briefingId) => {
      await writeCredential(state.dir, ORIGIN);
      const { openReview } = await load();
      const calls = mockFetch(() => entered({ briefingId }));
      const snap = await openReview(SHARE);
      expect(calls).toHaveLength(1);
      expect(snap.commentSource).toBe("session");
    },
  );

  it.each([401, 403, 404, 500])("falls back to the session when the listing answers %i", async (status) => {
    await writeCredential(state.dir, ORIGIN);
    const { openReview } = await load();
    mockFetch((call) => (call.method === "POST" ? entered() : json({ error: "no" }, { status })));
    const snap = await openReview(SHARE);
    expect(snap.publisherAccess).toBe(false);
    expect(snap.commentSource).toBe("session");
  });

  it("uses the Room's decision when the publisher has none", async () => {
    const { openReview } = await load();
    mockFetch(() => entered({ decided: { decision: "approved" } }));
    expect((await openReview(SHARE)).decision).toEqual({ decision: "approved", reason: null, by: null, at: null });
  });

  it("ignores a malformed credential file", async () => {
    await writeCredential(state.dir, ORIGIN, "{not json");
    const { deviceCredential } = await load();
    expect(await deviceCredential(ORIGIN)).toBeNull();
    await writeCredential(state.dir, ORIGIN, { deviceId: 1, secret: "x" });
    expect(await deviceCredential(ORIGIN)).toBeNull();
  });
});

describe("postComment", () => {
  const input = { shareUrl: SHARE, briefingId: "briefing:abc123", quote: "Do it.", body: " Why? ", name: "" };

  it("validates the comment before any request", async () => {
    const { postComment } = await load();
    const calls = mockFetch(() => json({}));
    await expect(postComment({ ...input, body: "  " })).rejects.toThrow("Write a comment first.");
    await expect(postComment({ ...input, quote: "" })).rejects.toThrow("A comment needs a quote from the document.");
    await expect(postComment({ ...input, quote: " \n " })).rejects.toThrow("A comment needs a quote from the document.");
    expect(calls).toHaveLength(0);
  });

  it("refuses when a newer version arrived", async () => {
    const { postComment } = await load();
    mockFetch(() => entered({ briefingId: "briefing:newer" }));
    await expect(postComment(input)).rejects.toThrow("A newer version of this document arrived.");
  });

  it("posts the annotation with the session cookie and CSRF token", async () => {
    const { postComment } = await load();
    const calls = mockFetch((call) =>
      (call.body as { action?: string }).action === "enter" ? entered() : json({ resultId: "result:9" }),
    );
    expect(await postComment(input)).toEqual({ resultId: "result:9", as: "Quiet Otter" });
    const post = calls[1];
    expect(post.headers.cookie).toBe("relay_room_session=cookie-1");
    expect(post.headers["x-relay-room-csrf"]).toBe("csrf-1");
    const body = post.body as { review: string; result: string };
    const annotation = JSON.parse(body.review);
    expect(annotation).toMatchObject({
      type: "Annotation",
      briefing: "briefing:abc123",
      by: "person:Quiet Otter",
      target: "artifact:1",
      body: "Why?",
      selectors: [{ type: "TextQuoteSelector", exact: "Do it." }],
    });
    expect(annotation.id).toMatch(/^annotation:[0-9a-f]{32}$/);
    expect(JSON.parse(body.result)).toMatchObject({ mode: "feedback", actor: "person:Quiet Otter" });
  });

  it("sends the quote exactly as given, a code body's whitespace included", async () => {
    const { postComment } = await load();
    const calls = mockFetch((call) =>
      (call.body as { action?: string }).action === "enter" ? entered() : json({ resultId: "result:3" }),
    );
    await postComment({ ...input, quote: "let pear = 3;  \n" });
    const annotation = JSON.parse((calls[1].body as { review: string }).review);
    expect(annotation.selectors).toEqual([{ type: "TextQuoteSelector", exact: "let pear = 3;  \n" }]);
  });

  it("sets the reviewer name first when one is given", async () => {
    const { postComment } = await load();
    const calls = mockFetch((call) => {
      const action = (call.body as { action?: string }).action;
      if (action === "enter") return entered();
      if (action === "reviewer") return json({ reviewer: { displayName: "Ada" } });
      return json({ resultId: "result:1" });
    });
    expect(await postComment({ ...input, name: "Ada" })).toEqual({ resultId: "result:1", as: "Ada" });
    expect(calls[1].body).toEqual({ action: "reviewer", name: "Ada" });
  });

  it("takes the name from a top-level displayName when the reply has no reviewer", async () => {
    const { postComment } = await load();
    const calls = mockFetch((call) => {
      const action = (call.body as { action?: string }).action;
      if (action === "enter") return entered();
      if (action === "reviewer") return json({ displayName: "Canonical" });
      return json({ resultId: "result:1" });
    });
    expect(await postComment({ ...input, name: "Requested" })).toEqual({ resultId: "result:1", as: "Canonical" });
    expect(calls[1].body).toEqual({ action: "reviewer", name: "Requested" });
    const sent = calls[2].body as { review: string; result: string };
    expect(JSON.parse(sent.review).by).toBe("person:Canonical");
    expect(JSON.parse(sent.result).actor).toBe("person:Canonical");
  });

  // The answer to naming the reviewer must be an object. Anything else stops the comment before it is sent.
  it.each([
    ["false", false],
    ["null", null],
    ["a number", 7],
    ["a string", "Ada"],
  ])("sends no comment when the reviewer-name reply is %s", async (_name, body) => {
    const { postComment } = await load();
    const calls = mockFetch((call) => {
      const action = (call.body as { action?: string }).action;
      if (action === "enter") return entered();
      if (action === "reviewer") return json(body);
      return json({ resultId: "result:1" });
    });
    const failure = await postComment({ ...input, name: "Ada" }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    // The engine's own error for `"displayName" in <reply>`, which the comment panel shows.
    expect((failure as TypeError).message).toBe(`Cannot use 'in' operator to search for 'displayName' in ${String(body)}`);
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => (call.body as { action?: string }).action)).toEqual(["enter", "reviewer"]);
  });

  it("re-enters once on a refused CSRF token and retries with the new one", async () => {
    const { postComment } = await load();
    let enters = 0;
    let posts = 0;
    const calls = mockFetch((call) => {
      if ((call.body as { action?: string }).action === "enter") {
        enters += 1;
        return entered({ csrfToken: `csrf-${enters}` }, undefined, `cookie-${enters}`);
      }
      posts += 1;
      return posts === 1 ? json({ error: "invalid CSRF token" }, { status: 403 }) : json({ resultId: "result:2" });
    });
    expect(await postComment(input)).toEqual({ resultId: "result:2", as: "Quiet Otter" });
    const resultPosts = calls.filter((c) => (c.body as { action?: string }).action !== "enter");
    expect(resultPosts.map((c) => c.headers["x-relay-room-csrf"])).toEqual(["csrf-1", "csrf-2"]);
    expect(resultPosts[1].headers.cookie).toBe("relay_room_session=cookie-2");
    expect(enters).toBe(2);
  });

  it("retries a refused CSRF token only once", async () => {
    const { postComment } = await load();
    mockFetch((call) =>
      (call.body as { action?: string }).action === "enter"
        ? entered()
        : json({ error: "invalid CSRF token" }, { status: 403 }),
    );
    await expect(postComment(input)).rejects.toThrow(/^Review refused \(403\)\.$/);
  });

  it("does not re-enter for other refusals", async () => {
    const { postComment, ReviewError } = await load();
    let enters = 0;
    mockFetch((call) => {
      if ((call.body as { action?: string }).action === "enter") {
        enters += 1;
        return entered();
      }
      return json({ error: "session revoked" }, { status: 401 });
    });
    const error = await postComment(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewError);
    expect((error as Error).message).toBe("Review refused (401).");
    expect(enters).toBe(1);
  });

  it("re-enters for a refused CSRF token whose error is written in Unicode escapes", async () => {
    const { postComment } = await load();
    let posts = 0;
    const escaped = JSON.stringify({ error: "invalid CSRF token" }).replace(
      /[A-Za-z ]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    expect(escaped).not.toMatch(/csrf/i);
    const calls = mockFetch((call) => {
      if ((call.body as { action?: string }).action === "enter") return entered();
      posts += 1;
      return posts === 1
        ? new Response(escaped, { status: 403, headers: { "content-type": "application/json" } })
        : json({ resultId: "result:2" });
    });
    expect(await postComment(input)).toEqual({ resultId: "result:2", as: "Quiet Otter" });
    expect(calls).toHaveLength(4);
  });

  it("does not re-enter when CSRF appears only beside the error", async () => {
    const { postComment } = await load();
    const calls = mockFetch((call) =>
      (call.body as { action?: string }).action === "enter"
        ? entered()
        : json({ error: "session revoked", detail: "CSRF" }, { status: 401 }),
    );
    await expect(postComment(input)).rejects.toThrow(/^Review refused \(401\)\.$/);
    expect(calls).toHaveLength(2);
    expect(calls.filter((c) => (c.body as { action?: string }).action === "enter")).toHaveLength(1);
  });

  it("fails when the session has no name", async () => {
    const { postComment } = await load();
    mockFetch(() => entered({ anonymousAlias: undefined }, { anonymousAlias: undefined }));
    await expect(postComment(input)).rejects.toThrow("Review gave this session no name.");
  });
});
