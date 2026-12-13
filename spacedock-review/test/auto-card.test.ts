// Share links a reply names get a card at turn end when no tool call carded them. Demo data only; no network.
import { beforeEach, describe, expect, it, vi } from "vitest";

const paired: string[] = [];
vi.mock("../server/relay", async (original) => ({
  ...(await original<typeof import("../server/relay")>()),
  countsNow: async () => true,
  pairedOrigins: async () => paired,
  openReview: async () => {
    throw new Error("offline");
  },
}));

const { flushCards, showReviewTool, REVIEW_CARD_INSTRUCTIONS } = await import("../server/card-tool");
const { default: contribute } = await import("../index.server");

const X = "https://review.spacedock.md/r/demo_x";
const Y = "https://review.spacedock.md/r/demo_y";

type Row = { id: string; kind: string; version: number; data: { shareUrl: string; rowId?: string } };

async function flush(agent: string, replies: string[]): Promise<string[]> {
  const rows: Row[] = [];
  await flushCards(agent, async (row) => void rows.push(row as Row), replies);
  return rows.map((r) => r.data.shareUrl);
}

let n = 0;
let agent = "";
beforeEach(() => {
  agent = `a-${n++}`;
  paired.length = 0;
});

describe("automatic cards for links in a reply", () => {
  it("cards one link, leaving trailing punctuation out", async () => {
    expect(await flush(agent, [`Here: ${X}`])).toEqual([X]);
    expect(await flush("b" + agent, [`Open ${X}.`])).toEqual([X]);
    expect(await flush("c" + agent, [`(see ${X})`])).toEqual([X]);
  });

  it("gives each automatic row its own id, carried in its data, in the card kind", async () => {
    const rows: Row[] = [];
    await flushCards(agent, async (row) => void rows.push(row as Row), [`${X} ${Y}`]);
    expect(rows.map((r) => r.kind)).toEqual(["spacedock-review-card", "spacedock-review-card"]);
    expect(rows.every((r) => r.version === 1 && r.data.rowId === r.id)).toBe(true);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });

  it("cards a link the tool also carded once, the tool's card first", async () => {
    await showReviewTool.execute({ url: X, title: "Draft proposal" }, { agent: { id: agent } } as never);
    const rows: Row[] = [];
    await flushCards(agent, async (row) => void rows.push(row as Row), [`First compare ${Y} with ${X}`]);
    expect(rows.map((r) => r.data.shareUrl)).toEqual([X, Y]);
    expect(rows[0].id).not.toContain("auto");
    expect(rows[1].id).toContain("auto");
  });

  it("gives two links, one repeated, across messages in first-mention order", async () => {
    expect(await flush(agent, [`First ${Y} then ${X} again ${Y}`, `Then ${X} and ${Y}`])).toEqual([Y, X]);
  });

  it("does not join the end of one message to the start of the next", async () => {
    expect(await flush(agent, ["https://review.spacedock.md/r/demo", "_x"])).toEqual([
      "https://review.spacedock.md/r/demo",
    ]);
  });

  it("gives one card for a fragment, an upper-case host, an explicit port and plain", async () => {
    expect(
      await flush(agent, [`${X}#decide https://REVIEW.SPACEDOCK.MD/r/demo_x https://review.spacedock.md:443/r/demo_x ${X}`]),
    ).toEqual([X]);
  });

  it("cards a markdown link and a link after a closed fence", async () => {
    expect(await flush(agent, [`[Open draft](${X})`])).toEqual([X]);
    expect(await flush("b" + agent, [`Example:\n\`\`\`text\n${Y}\n\`\`\`\nReal: ${X}`])).toEqual([X]);
  });

  it.each([
    ["a non-review url", "See https://example.com/r/demo_x"],
    ["an http review url", "See http://review.spacedock.md/r/demo_x"],
    ["a review url that is not a share link", "See https://review.spacedock.md/web/formats.md"],
    ["a longer path", `See ${X}/more`],
    ["a query", `See ${X}?a=b`],
    ["an unpaired lookalike host", "See https://review.spacedock.md.evil.example/r/demo_x"],
    ["a fenced block", `Example only:\n\`\`\`text\n${X}\n\`\`\``],
    ["a tilde fence", `Example only:\n~~~\n${X}\n~~~`],
    ["an unclosed fence", `Example only:\n\`\`\`\n${X}`],
    ["inline code", `Example: \`${X}\``],
    ["no link", "I'll take a look."],
  ])("gives no card for %s", async (_name, text) => {
    expect(await flush(agent, [text])).toEqual([]);
  });

  it("cards a link on a paired origin and not on an unpaired one", async () => {
    const other = "https://review.example.test/r/demo_p";
    expect(await flush(agent, [other])).toEqual([]);
    paired.push("https://review.example.test");
    expect(await flush("b" + agent, [other])).toEqual([other]);
  });

  it("does not card a link carded earlier in the same agent's chat, but does for another agent", async () => {
    expect(await flush(agent, [X])).toEqual([X]);
    expect(await flush(agent, [`again ${X}`])).toEqual([]);
    expect(await flush("other-" + agent, [X])).toEqual([X]);
    const result = await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
    expect(result).not.toHaveProperty("isError");
    expect(await flush(agent, [])).toEqual([X]);
  });

  it("forgets a link whose append the host refused, and does not throw", async () => {
    await expect(
      flushCards(agent, async () => Promise.reject(new Error("refused")), [X]),
    ).resolves.toBeUndefined();
    expect(await flush(agent, [X])).toEqual([X]);
  });

  it("appends the tool's cards once even with no replies", async () => {
    await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
    expect(await flush(agent, [])).toEqual([X]);
    expect(await flush(agent, [])).toEqual([]);
  });
});

describe("the turn hook", () => {
  type Hook = (event: unknown, ctx: unknown) => Promise<void>;
  function setup(refetch: () => Promise<unknown>) {
    const hooks: Record<string, Hook> = {};
    const server = {
      handle: () => {},
      addHook: (name: string, fn: Hook) => void (hooks[name] = fn),
    };
    contribute(server as never);
    const appended: Array<{ data: { shareUrl: string } }> = [];
    const append = vi.fn(async (row: { data: { shareUrl: string } }) => void appended.push(row));
    const paseo = { agents: { ref: () => ({ timeline: { refetch, append } }) } };
    const run = (turnId: string | null, kind = "completed") =>
      hooks["agent.turn.after"]({ agent: { id: agent }, turnId, outcome: { kind } }, { paseo });
    return { run, appended, append };
  }
  const A = (turnId: string | undefined, text: string, type = "assistant_message") => ({
    turnId,
    item: { type, text },
  });

  it("reads the turn whole and cards links from its assistant messages only", async () => {
    const refetch = vi.fn(async () => ({
      entries: [
        A("t1", `Hello ${X}`),
        A("t1", `thinking ${Y}`, "reasoning"),
        A("t1", `I've responded on Spacedock Review to ${Y}`, "user_message"),
        { turnId: "t1", item: { type: "tool_call", detail: { output: Y } } },
        A("t0", "https://review.spacedock.md/r/demo_old"),
        A(undefined, "https://review.spacedock.md/r/demo_untagged"),
      ],
    }));
    const { run, appended } = setup(refetch);
    await run("t1");
    expect(refetch).toHaveBeenCalledWith({ direction: "tail", limit: 1, wholeTurns: true });
    expect(appended.map((r) => r.data.shareUrl)).toEqual([X]);
  });

  it("appends no automatic card for a null turn, an empty or mismatched page, a failed read, or a failed or canceled turn", async () => {
    for (const [turnId, kind, refetch] of [
      [null, "completed", async () => ({ entries: [A(undefined, X)] })],
      ["t1", "completed", async () => ({ entries: [] })],
      ["t1", "completed", async () => ({ entries: [A("t2", X)] })],
      ["t1", "completed", async () => Promise.reject(new Error("rpc"))],
      ["t1", "failed", async () => ({ entries: [A("t1", X)] })],
      ["t1", "canceled", async () => ({ entries: [A("t1", X)] })],
    ] as const) {
      const { run, appended } = setup(refetch);
      await expect(run(turnId, kind)).resolves.toBeUndefined();
      expect(appended).toEqual([]);
    }
  });

  it("still appends the tool's queued card once when the read is empty or throws", async () => {
    for (const refetch of [async () => ({ entries: [] }), async () => Promise.reject(new Error("rpc"))]) {
      agent = `a-${n++}`;
      await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
      const { run, appended } = setup(refetch);
      await run("t1");
      await run("t1");
      expect(appended.map((r) => r.data.shareUrl)).toEqual([X]);
    }
  });

  it("does not throw when the host rejects an append", async () => {
    const { run, append } = setup(async () => ({ entries: [A("t1", X)] }));
    append.mockRejectedValue(new Error("refused"));
    await expect(run("t1")).resolves.toBeUndefined();
  });
});

describe("the instructions", () => {
  it("name any share link and never pasting it, and keep the consent and responded paragraphs", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toContain("any review.spacedock.md share link");
    expect(REVIEW_CARD_INSTRUCTIONS).toContain("never paste");
    expect(REVIEW_CARD_INSTRUCTIONS).toContain("Before the first upload of a document, ask once");
    expect(REVIEW_CARD_INSTRUCTIONS).toContain("they pressed I've responded on a card");
  });
});
