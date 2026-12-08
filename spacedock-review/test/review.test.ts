import { describe, expect, it } from "vitest";
import {
  commentRpc,
  findShareUrls,
  hasShareShape,
  homeRpc,
  isShareUrl,
  notReviewOriginMessage,
  openReviewRpc,
  publishRpc,
  reviewCardSchema,
  reviewSnapshot,
} from "../shared/review";

describe("hasShareShape", () => {
  it.each([
    "https://review.spacedock.md/r/abc",
    "https://review.spacedock.md/r/A-b_9",
    "https://localhost:8443/r/x",
    `https://review.spacedock.md/r/${"a".repeat(128)}`,
  ])("accepts %s", (url) => expect(hasShareShape(url)).toBe(true));

  it.each([
    "http://review.spacedock.md/r/abc",
    "https://review.spacedock.md/r/abc#c1",
    "https://review.spacedock.md/r/abc/",
    "https://review.spacedock.md/r/abc.",
    "https://review.spacedock.md/r/",
    "https://review.spacedock.md/s/abc",
    "https://user@evil.example/r/abc",
    "https://evil_host.example/r/abc",
    "https://review.spacedock.md:port/r/abc",
    `https://review.spacedock.md/r/${"a".repeat(129)}`,
    " https://review.spacedock.md/r/abc",
    "",
  ])("rejects %j", (url) => expect(hasShareShape(url)).toBe(false));
});

describe("isShareUrl: which origins count", () => {
  const PAIRED = ["https://relay.example.test"];

  it("always takes review.spacedock.md", () => {
    expect(isShareUrl("https://review.spacedock.md/r/abc123", [])).toBe(true);
  });

  it("refuses an /r/ link on any other host", () => {
    expect(isShareUrl("https://www.reddit.com/r/programming", [])).toBe(false);
    expect(isShareUrl("https://www.reddit.com/r/programming", PAIRED)).toBe(false);
  });

  it("takes a paired origin and only that origin", () => {
    expect(isShareUrl("https://relay.example.test/r/abc123", PAIRED)).toBe(true);
    expect(isShareUrl("https://relay.example.test/r/abc123", [])).toBe(false);
    expect(isShareUrl("https://other.example.test/r/abc123", PAIRED)).toBe(false);
    expect(isShareUrl("https://relay.example.test:8443/r/abc123", PAIRED)).toBe(false);
  });

  it("compares origins as URL origins: host case and the default port do not matter", () => {
    expect(isShareUrl("https://Relay.Example.test:443/r/abc123", PAIRED)).toBe(true);
    expect(isShareUrl("https://relay.example.test/r/abc123", ["https://RELAY.example.test:443"])).toBe(true);
  });

  it("ignores a paired entry that is not an https origin", () => {
    expect(isShareUrl("https://relay.example.test/r/abc123", ["http://relay.example.test", "not a url"])).toBe(false);
  });

  it("names the host and what counts in its refusal", () => {
    expect(notReviewOriginMessage("https://www.reddit.com/r/x")).toBe(
      "www.reddit.com is not a Spacedock Review service this computer knows. " +
        "Only review.spacedock.md links, or links on a server this computer is paired with, open in Paseo.",
    );
  });
});

describe("findShareUrls", () => {
  it("finds links in prose and drops trailing punctuation", () => {
    expect(
      findShareUrls("See https://review.spacedock.md/r/abc. Also (https://review.spacedock.md/r/def), ok?", []),
    ).toEqual(["https://review.spacedock.md/r/abc", "https://review.spacedock.md/r/def"]);
  });

  it("keeps ports and stops at a fragment", () => {
    expect(findShareUrls("at https://localhost:8443/r/x_1#comment-2!", ["https://localhost:8443"])).toEqual([
      "https://localhost:8443/r/x_1",
    ]);
  });

  it("dedupes and keeps first-seen order", () => {
    const a = "https://review.spacedock.md/r/a";
    const b = "https://review.spacedock.md/r/b";
    expect(findShareUrls(`${b} ${a} ${b} ${a}`, [])).toEqual([b, a]);
  });

  it("ignores http links, other paths and bad hosts", () => {
    expect(
      findShareUrls("http://review.spacedock.md/r/abc https://review.spacedock.md/x/abc https://bad_host/r/abc", []),
    ).toEqual([]);
  });

  it("is stable across calls (global regex state does not leak)", () => {
    const text = "https://review.spacedock.md/r/abc";
    expect(findShareUrls(text, [])).toEqual([text]);
    expect(findShareUrls(text, [])).toEqual([text]);
  });

  it("returns an empty list for text without links", () => {
    expect(findShareUrls("nothing here", [])).toEqual([]);
  });

  it("leaves out /r/ links on origins that do not count, keeping the rest", () => {
    const text =
      "https://www.reddit.com/r/programming then https://relay.example.test/r/abc123 and https://review.spacedock.md/r/abc123";
    expect(findShareUrls(text, [])).toEqual(["https://review.spacedock.md/r/abc123"]);
    expect(findShareUrls(text, ["https://relay.example.test"])).toEqual([
      "https://relay.example.test/r/abc123",
      "https://review.spacedock.md/r/abc123",
    ]);
  });
});

describe("schemas", () => {
  const snapshot = {
    shareUrl: "https://review.spacedock.md/r/abc",
    briefingId: "briefing:abc",
    version: 1,
    question: null,
    publishedAt: null,
    artifactSha256: null,
    documentName: "plan.md",
    mediaType: "text/markdown",
    document: "# Plan",
    reviewerName: "Guest",
    publisherAccess: false,
    commentSource: "session",
    publisherReadError: null,
    decideUrl: null,
    comments: [
      {
        id: null,
        author: "Ann",
        authorKind: "person",
        body: "Looks good",
        quote: "Plan",
        receivedAt: null,
        earlierVersion: false,
        mine: true,
      },
    ],
    decision: { decision: "approved", reason: null, by: "Ann", at: null },
    fetchedAt: "2026-12-01T00:00:00Z",
  };

  it("parses a review snapshot", () => {
    expect(reviewSnapshot.parse(snapshot)).toEqual(snapshot);
    expect(openReviewRpc.output.parse(snapshot)).toEqual(snapshot);
  });

  it("rejects an unknown author kind or comment source", () => {
    expect(
      reviewSnapshot.safeParse({ ...snapshot, comments: [{ ...snapshot.comments[0], authorKind: "bot" }] }).success,
    ).toBe(false);
    expect(reviewSnapshot.safeParse({ ...snapshot, commentSource: "web" }).success).toBe(false);
  });

  it("names the RPCs and checks their inputs", () => {
    expect([openReviewRpc.name, commentRpc.name, publishRpc.name, homeRpc.name]).toEqual([
      "review.open",
      "review.comment",
      "review.publish",
      "review.home",
    ]);
    expect(publishRpc.input.parse({ path: "/a.md" })).toEqual({ path: "/a.md" });
    expect(commentRpc.input.safeParse({ shareUrl: "x", briefingId: "y", quote: "q", body: "b" }).success).toBe(false);
  });

  it("parses a Home list and a card", () => {
    const row = {
      shareUrl: "https://review.spacedock.md/r/abc",
      title: "Ship?",
      documentName: null,
      localPath: null,
      source: "opened",
      createdAt: null,
      expiresAt: null,
      revokedAt: null,
      openedAt: "2026-12-01T00:00:00Z",
      state: "active",
    };
    const list = { rows: [row], paired: [], listError: null, fetchedAt: "2026-12-01T00:00:00Z" };
    expect(homeRpc.output.parse(list)).toEqual(list);
    expect(homeRpc.output.safeParse({ ...list, rows: [{ ...row, state: "gone" }] }).success).toBe(false);
    const card = {
      shareUrl: row.shareUrl,
      title: null,
      question: null,
      documentName: null,
      version: null,
      commentCount: null,
      decision: null,
    };
    expect(reviewCardSchema.parse(card)).toEqual(card);
  });
});

describe("link refusals", () => {
  it("round-trips a refusal through its error message", async () => {
    const { linkRefusalIn, refusalMessage, refusalOfMessage } = await import("../shared/review");
    const refusal = linkRefusalIn(410, '{"error":"briefing has expired"}');
    expect(refusal?.label).toBe("Link expired");
    expect(refusal && refusalOfMessage(refusalMessage(refusal))).toEqual(refusal);
    expect(refusalOfMessage("Could not open the review: boom")).toBeNull();
    expect(linkRefusalIn(401, '{"error":"session has expired"}')).toBeNull();
    expect(linkRefusalIn(410, "briefing has expired")).toBeNull();
  });

  it("matches the whole error wording exactly, as Review Web does", async () => {
    const { linkRefusalIn } = await import("../shared/review");
    expect(linkRefusalIn(404, '{"error":"room not found"}')?.label).toBe("Link not found");
    expect(linkRefusalIn(409, '{"error":"previous room not found; retry"}')).toBeNull();
    expect(linkRefusalIn(410, '{"error":"Briefing has expired"}')).toBeNull();
    expect(linkRefusalIn(410, '{"error":" briefing has expired"}')).toBeNull();
  });
});

describe("sentAgo", () => {
  const now = Date.parse("2026-06-15T12:00:00Z");
  const before = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000;

  it("rounds down minutes, hours and days as Review Web does", async () => {
    const { sentAgo } = await import("../client/sent");
    expect(sentAgo(before(59 * MIN + 59_000), now)).toBe("59 min ago");
    expect(sentAgo(before(90 * MIN), now)).toBe("1 h ago");
    expect(sentAgo(before(47 * 60 * MIN), now)).toBe("1 d ago");
    expect(sentAgo(before(29 * 24 * 60 * MIN + 23 * 60 * MIN), now)).toBe("29 d ago");
  });

  it("reads Sent now under a minute, as Review Web's facts row does", async () => {
    const { sentAgo } = await import("../client/sent");
    expect(`Sent ${sentAgo(before(0), now)}`).toBe("Sent now");
    expect(`Sent ${sentAgo(before(30_000), now)}`).toBe("Sent now");
    expect(`Sent ${sentAgo(before(59_999), now)}`).toBe("Sent now");
    expect(`Sent ${sentAgo(before(MIN), now)}`).toBe("Sent 1 min ago");
  });

  it("shows the short date from 30 days on", async () => {
    const { sentAgo } = await import("../client/sent");
    const at = new Date(now - 30 * 24 * 60 * MIN);
    expect(sentAgo(at.toISOString(), now)).toBe(at.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    expect(sentAgo(at.toISOString(), now)).not.toMatch(/ago$/);
  });

  it("is null for a missing or unreadable time", async () => {
    const { sentAgo } = await import("../client/sent");
    expect(sentAgo(null, now)).toBeNull();
    expect(sentAgo("not a time", now)).toBeNull();
  });
});
