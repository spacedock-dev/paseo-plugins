// The card's timeline row: each spacedock_review_show call appends a row with its own id, and the card's
// data carries that id, because the renderer is not given it. Demo data only; no network.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../server/relay", async (original) => ({
  ...(await original<typeof import("../server/relay")>()),
  countsNow: async () => true,
  openReview: async () => {
    throw new Error("offline");
  },
}));

const { flushCards, showReviewTool } = await import("../server/card-tool");
const { REVIEW_CARD_KIND, reviewCardSchema } = await import("../shared/review");

const SHARE = "https://review.spacedock.md/r/demo_row";

afterEach(() => void vi.restoreAllMocks());

describe("the card row", () => {
  it("stops path alone before reading a file and rejects conflicting create inputs", async () => {
    const path = "/demo.md";
    const context = { agent: { id: "no-send" } } as never;
    for (const args of [{ path }, { path, url: " " }, { path, url: "#fragment" }]) {
      const result = await showReviewTool.execute(showReviewTool.input.parse(args), context);
      expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/Nothing was sent.*expectedUrl/) });
      expect(result).not.toHaveProperty("structuredContent");
    }
    expect(showReviewTool.input.parse({ path, create: true })).toEqual({ path, create: true });
    for (const args of [{ create: true }, { path, create: true, url: SHARE }, { path, create: true, expectedUrl: SHARE }]) {
      expect(await showReviewTool.execute(showReviewTool.input.parse(args), context)).toMatchObject({ isError: true });
    }
    await flushCards("no-send", async () => { throw new Error("Unexpected success card"); });
  });

  it("accepts expectedUrl only with path and without url, while path plus url stays read-only", async () => {
    const context = { agent: { id: "read-only" } } as never;
    for (const args of [{ expectedUrl: SHARE }, { expectedUrl: SHARE, url: SHARE, path: "/demo.md" }]) {
      const input = showReviewTool.input.parse(args);
      expect(input).toMatchObject({ expectedUrl: SHARE });
      expect(await showReviewTool.execute(input, context)).toMatchObject({ isError: true });
    }
    expect(await showReviewTool.execute({ path: "/demo.md", url: SHARE }, context))
      .toMatchObject({ structuredContent: { published: false, version: null } });
    const rows: unknown[] = [];
    await flushCards("read-only", async (row) => void rows.push(row));
    expect(rows).toHaveLength(1);
  });

  // Review round 2, finding 1: two cards for one link in the same millisecond are still two rows
  it("gives two cards for one link at the same moment their own row ids, carried in their data", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    for (let i = 0; i < 2; i++) {
      const result = await showReviewTool.execute({ url: SHARE }, { agent: { id: "a-row" } } as never);
      expect(result).not.toHaveProperty("isError");
    }
    const rows: { id: string; kind: string; data: { rowId?: string; shareUrl: string } }[] = [];
    await flushCards("a-row", async (row) => void rows.push(row));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.kind)).toEqual([REVIEW_CARD_KIND, REVIEW_CARD_KIND]);
    expect(rows[0].id).not.toBe(rows[1].id);
    for (const row of rows) {
      expect(row.data.rowId).toBe(row.id);
      expect(reviewCardSchema.parse(row.data).rowId).toBe(row.id);
    }
  });

  it("still reads a card shown before cards carried a row id", () => {
    const old = { shareUrl: SHARE, title: null, question: null, documentName: null, version: null, commentCount: null, decision: null };
    expect(reviewCardSchema.parse(old)).toEqual(old);
  });
});
