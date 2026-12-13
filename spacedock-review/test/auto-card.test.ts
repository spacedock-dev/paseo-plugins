// Share links a reply names get a card at turn end when no tool call carded them. Demo data only; no network.
import { beforeEach, describe, expect, it, vi } from "vitest";

const paired: string[] = [];
const openReviewMock = vi.fn(async (_url: string): Promise<unknown> => {
  throw new Error("offline");
});
vi.mock("../server/relay", async (original) => ({
  ...(await original<typeof import("../server/relay")>()),
  countsNow: async () => true,
  pairedOrigins: async () => paired,
  openReview: (url: string) => openReviewMock(url),
}));

const { flushCards, showReviewTool } = await import("../server/card-tool");
const { default: contribute } = await import("../index.server");

const X = "https://review.spacedock.md/r/demo_x";
const Y = "https://review.spacedock.md/r/demo_y";

type Row = { id: string; kind: string; version: number; data: { shareUrl: string; rowId?: string } };

async function flush(agent: string, replies: string[]): Promise<string[]> {
  const rows: Row[] = [];
  await flushCards(agent, async (row) => void rows.push(row as Row), replies);
  return rows.map((r) => r.data.shareUrl);
}

async function flushWith(agent: string, replies: string[], isCurrent: () => boolean): Promise<string[]> {
  const rows: Row[] = [];
  await flushCards(agent, async (row) => void rows.push(row as Row), replies, undefined, isCurrent);
  return rows.map((r) => r.data.shareUrl);
}

let n = 0;
let agent = "";
beforeEach(() => {
  agent = `a-${n++}`;
  paired.length = 0;
  openReviewMock.mockReset();
  openReviewMock.mockRejectedValue(new Error("offline"));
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

  it("keeps a share id's own _ and - at the end, and drops only sentence punctuation", async () => {
    const dashed = "https://review.spacedock.md/r/demo-x-";
    expect(await flush(agent, ["See https://review.spacedock.md/r/demo_x_."])).toEqual([
      "https://review.spacedock.md/r/demo_x_",
    ]);
    expect(await flush("b" + agent, [`See ${dashed}, then`])).toEqual([dashed]);
  });

  it("treats a code span across lines as code, and an empty fence as closed", async () => {
    expect(await flush(agent, [`Example \`see\n${X}\` done`])).toEqual([]);
    expect(await flush("b" + agent, [`\`\`\`\n\`\`\`\nReal ${Y}`])).toEqual([Y]);
    expect(await flush("c" + agent, [`\`\`\`\nin fence ${Y}\n\`\`\`\nReal ${X}`])).toEqual([X]);
  });

  it("gives an automatic card the same details the tool's card gets, and link-only when they cannot be read", async () => {
    const snapshot = {
      question: "Ship the demo?",
      documentName: "demo.md",
      version: 3,
      comments: [{}],
      decision: { decision: "approve" },
    };
    const details = (url: string) => ({
      shareUrl: url,
      title: null,
      question: "Ship the demo?",
      documentName: "demo.md",
      version: 3,
      commentCount: 1,
      decision: "approve",
    });
    openReviewMock.mockResolvedValue(snapshot);
    const auto: Row[] = [];
    await flushCards(agent, async (row) => void auto.push(row as Row), [`${X} ${Y}`]);
    expect(auto.map((r) => r.data)).toEqual([
      { ...details(X), rowId: auto[0].id },
      { ...details(Y), rowId: auto[1].id },
    ]);
    // The tool path carries the same fields.
    await showReviewTool.execute({ url: X }, { agent: { id: "t" + agent } } as never);
    const tool: Row[] = [];
    await flushCards("t" + agent, async (row) => void tool.push(row as Row));
    expect(tool[0].data).toEqual({ ...details(X), rowId: tool[0].id });
    // Unreadable details still card the link.
    openReviewMock.mockRejectedValue(new Error("offline"));
    const bare: Row[] = [];
    await flushCards("b" + agent, async (row) => void bare.push(row as Row), [X]);
    expect(bare[0].data).toMatchObject({ shareUrl: X, title: null, documentName: null, version: null });
  });

  it("does not wait long for details that never arrive", async () => {
    vi.useFakeTimers();
    try {
      openReviewMock.mockReturnValue(new Promise(() => {}));
      const rows: Row[] = [];
      const done = flushCards(agent, async (row) => void rows.push(row as Row), [X]);
      await vi.advanceTimersByTimeAsync(6000);
      await done;
      expect(rows.map((r) => r.data.shareUrl)).toEqual([X]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use up the once-per-chat card when the tool's own card is refused", async () => {
    await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
    await expect(flushCards(agent, async () => Promise.reject(new Error("refused")), [X])).rejects.toThrow("refused");
    expect(await flush(agent, [`again ${X}`])).toEqual([X]);
  });

  it("reads code the way Markdown does: CRLF, quotes, list items, info strings and escaped backticks", async () => {
    expect(await flush(agent, [`\`\`\`\r\n${X}\r\n\`\`\`\r\nReal ${Y}`])).toEqual([Y]);
    expect(await flush("b" + agent, [`> \`\`\`\n> ${X}\n> \`\`\`\nReal ${Y}`])).toEqual([Y]);
    expect(await flush("c" + agent, [`- item\n  \`\`\`\n  ${X}\n  \`\`\`\n- Real ${Y}`])).toEqual([Y]);
    expect(await flush("d" + agent, [`> \`\`\`\n> ${X}\n\nReal ${Y}`])).toEqual([Y]);
    // A backtick fence's info string has no backtick: this is an inline span, not a fence.
    expect(await flush("e" + agent, [`\`\`\`x\`\`\` then ${X}`])).toEqual([X]);
    // An escaped backtick opens no code span.
    expect(await flush("f" + agent, [`a \\\`b ${X} c\\\` d`])).toEqual([X]);
  });

  it("holds a link while its details are fetched, so overlapping flushes card it once", async () => {
    let release: (v: unknown) => void = () => {};
    openReviewMock.mockReturnValue(new Promise((resolve) => void (release = resolve)));
    const rows: Row[] = [];
    const append = async (row: unknown) => void rows.push(row as Row);
    const first = flushCards(agent, append, [X]);
    await vi.waitFor(() => expect(openReviewMock).toHaveBeenCalledTimes(1));
    const second = flushCards(agent, append, [X]);
    release({ question: null, documentName: "d.md", version: 1, comments: [], decision: null });
    await Promise.all([first, second]);
    expect(rows.map((r) => r.data.shareUrl)).toEqual([X]);
  });

  it("adds no automatic card once a newer turn began, and leaves the link for a later turn", async () => {
    let current = true;
    expect(await flushWith(agent, [X], () => current)).toEqual([X]);
    let release: (v: unknown) => void = () => {};
    openReviewMock.mockReturnValue(new Promise((resolve) => void (release = resolve)));
    const pending = flushWith("b" + agent, [Y], () => current);
    await vi.waitFor(() => expect(openReviewMock).toHaveBeenCalledTimes(1));
    current = false;
    release({ question: null, documentName: "d.md", version: 1, comments: [], decision: null });
    expect(await pending).toEqual([]);
    expect(await flush("b" + agent, [Y])).toEqual([Y]);
  });

  it("does not card a link automatically in the turn its explicit card was refused, only in a later one", async () => {
    await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
    const rows: Row[] = [];
    await expect(
      flushCards(agent, async (row) => (rows.push(row as Row), Promise.reject(new Error("refused"))), [`see ${X}`]),
    ).rejects.toThrow("refused");
    expect(rows).toHaveLength(1);
    expect(await flush(agent, [`later ${X}`])).toEqual([X]);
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
    const begin = (turnId: string) => hooks["agent.turn.before"]({ agent: { id: agent }, turnId }, { paseo });
    const run = (turnId: string | null, kind = "completed") =>
      hooks["agent.turn.after"]({ agent: { id: agent }, turnId, outcome: { kind } }, { paseo });
    return { run, begin, appended, append };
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

  it("leaves a newer turn's queued card to the newer turn's hook", async () => {
    let release: (page: unknown) => void = () => {};
    const slow = new Promise((resolve) => void (release = resolve));
    const first = setup(() => slow as Promise<unknown>);
    const older = first.run("t1");
    // The newer turn queues its card while the older hook's read is out.
    await showReviewTool.execute({ url: X }, { agent: { id: agent } } as never);
    release({ entries: [] });
    await older;
    expect(first.appended).toEqual([]);
    const second = setup(async () => ({ entries: [] }));
    await second.run("t2");
    expect(second.appended.map((r) => r.data.shareUrl)).toEqual([X]);
  });

  it("adds no automatic card for an older turn when a newer turn began during its read", async () => {
    let release: (page: unknown) => void = () => {};
    const slow = new Promise((resolve) => void (release = resolve));
    const { run, begin, appended } = setup(() => slow as Promise<unknown>);
    await begin("t1");
    const older = run("t1");
    await begin("t2");
    release({ entries: [A("t1", X)] });
    await older;
    expect(appended).toEqual([]);
  });

  it("does not throw when the host rejects an append", async () => {
    const { run, append } = setup(async () => ({ entries: [A("t1", X)] }));
    append.mockRejectedValue(new Error("refused"));
    await expect(run("t1")).resolves.toBeUndefined();
  });
});
