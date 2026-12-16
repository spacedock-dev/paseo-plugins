// Every agent open gets the spacedock_review_show tool and the instruction saying when to use it.
import { describe, expect, it } from "vitest";
import contribute from "../index.server";
import { readReviewTool, REVIEW_CARD_INSTRUCTIONS, showReviewTool } from "../server/card-tool";
import { RESPONDED_PREFIX, respondedMessage } from "../shared/responded";

type OpenRequest = { appendSystemPrompt?: string[]; tools: unknown[]; [key: string]: unknown };
type OpenHook = (event: { request: OpenRequest }) => Promise<OpenRequest>;

function openHook(): OpenHook {
  const hooks = new Map<string, unknown>();
  const server = {
    handle: () => {},
    addHook: (name: string, hook: unknown) => hooks.set(name, hook),
  };
  contribute(server as never);
  const hook = hooks.get("agent.open.before");
  expect(hook).toBeTypeOf("function");
  return hook as OpenHook;
}

describe("agent.open.before", () => {
  // Pairing is on: every agent also gets spacedock_review_pair (test/anonymous.test.ts covers both settings).
  it("adds the instruction and the tool to every open", async () => {
    const hook = openHook();
    for (const request of [
      { tools: [] },
      { tools: [{ name: "other_tool" }], appendSystemPrompt: ["Another plugin's instruction"] },
    ] satisfies OpenRequest[]) {
      const opened = await hook({ request: { ...request, env: {}, mcpServers: {} } });
      expect(opened.tools.slice(0, request.tools.length + 2)).toEqual([...request.tools, showReviewTool, readReviewTool]);
      expect(opened.tools.map((tool) => (tool as { name?: string }).name).slice(request.tools.length + 2)).toEqual(["spacedock_review_pair"]);
      expect(opened.appendSystemPrompt).toEqual([...(request.appendSystemPrompt ?? []), REVIEW_CARD_INSTRUCTIONS]);
      expect(opened.env).toEqual({});
    }
  });

  it("does not change the request it was given", async () => {
    const request: OpenRequest = { tools: [], appendSystemPrompt: ["kept"] };
    await openHook()({ request });
    expect(request).toEqual({ tools: [], appendSystemPrompt: ["kept"] });
  });
});

describe("the instruction", () => {
  it("names the tool and its path and url inputs", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toContain("`spacedock_review_show`");
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/`path`/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/`url`/);
    expect(showReviewTool.name).toBe("spacedock_review_show");
  });

  it("says when to use it and what not to do instead", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Markdown document/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/share link/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/File\(\)/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/deferred/);
  });

  it("says when not to use it", () => {
    const line = REVIEW_CARD_INSTRUCTIONS.split("\n").find((text) => text.startsWith("Do not use it for"));
    expect(line).toBeDefined();
    for (const word of ["code", "logs", "data files", "images", "config", "edit"]) expect(line).toContain(word);
  });

  it("distinguishes first uploads from updates and reports only confirmed delivery", () => {
    for (const text of [REVIEW_CARD_INSTRUCTIONS, showReviewTool.description]) {
      expect(text).toContain("original link in this conversation");
      expect(text).toContain("`expectedUrl`");
      expect(text).toContain("`create: true`");
      expect(text).toContain("Never turn an update into a new review");
      expect(text).toContain("structured receipt");
      expect(text).toContain("revised=true and the original shareUrl");
    }
  });

  it("says when to ask before uploading", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/uploads the document to Spacedock Review, where anyone with the link can read it until it expires/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Before the first upload of a document, ask once, in one short line/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Do not ask again for revisions of that document/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Do not ask at all when they asked for review: to review, approve \("draft \.\.\. for me to approve"\), comment on, send or share it; show the card at once/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Nor for a share link \(`url` uploads nothing\)/);
  });

  it("covers only the handover, after any checks or skills asked for (no precedence claim)", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Checks or skills they asked for run first; this covers only the handover/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/Do not ask where to show it/);
    expect(REVIEW_CARD_INSTRUCTIONS).not.toMatch(/ranks above|review skill/);
    expect(showReviewTool.description).not.toMatch(/ranks above|review skill/);
  });

  it("sends a document to read or approve to a .md file and the card, not inline", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/document for them to read or approve \(such as a plan they will approve\), write it to a \.md file and show it with the card, not inline/);
    expect(showReviewTool.description).toMatch(/document for them to read or approve \(such as a plan they will approve\) goes to a \.md file and this card, not inline/);
    expect(showReviewTool.description).toMatch(/approve, e\.g\. "draft \.\.\. for me to approve"/);
  });

  it("limits the title-only reply to a successful call", () => {
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/After a successful call, reply/);
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/If the call fails, say what failed; you may then give the local path/);
    expect(showReviewTool.description).toMatch(/If it fails, say so; you may give the local path/);
  });

  // B6: what to do when the person presses I've responded on a card
  const respondedLine = () =>
    REVIEW_CARD_INSTRUCTIONS.split("\n").find((text) => text.startsWith("When the person's message starts with"))!;

  it("says to read a response the I've responded button announces with spacedock_review_read first", () => {
    const line = respondedLine();
    expect(line).toBeDefined();
    expect(line).toContain(`"${RESPONDED_PREFIX}"`);
    expect(line).toContain(respondedMessage("Demo", "https://review.spacedock.md/r/demo").slice(0, RESPONDED_PREFIX.length));
    expect(line).toMatch(/Call `spacedock_review_read` with that link first/);
    expect(line).toMatch(/the link in the message \(not another review in this chat\)/);
    expect(line.indexOf("spacedock_review_read")).toBeLessThan(line.indexOf("subspace-relay-client"));
    expect(readReviewTool.name).toBe("spacedock_review_read");
  });

  // Revision: the message names the card's version; the tool's version is the link's current one
  it("says to compare the read version with the one named, and to report a newer one without acting", () => {
    expect(respondedMessage("Demo", "https://review.spacedock.md/r/demo", 2)).toContain("(version 2)");
    expect(respondedLine()).toMatch(
      /If its version is newer than the one the message names, say a newer version is out and do not act\./,
    );
  });

  it("says to act only on a binding decision, flag a session read as partial, and stop on a failed read", () => {
    const line = respondedLine();
    expect(line).toMatch(/Act only when binding is true; otherwise report the comments and wait\./);
    expect(line).toMatch(/With commentSource session or a readWarning, the comments may be partial; say so\./);
    expect(line).toMatch(/If the read fails or the link is revoked or expired, say so and do nothing else\./);
  });

  // Without the tool: the CLI, which shows no version, so its decision waits for the person's word (review
  // finding 3); without either: ask the person
  it("falls back to reporting subspace-relay-client feedback, acting only once the person confirms", () => {
    const line = respondedLine();
    expect(line).toMatch(
      /Without that tool, report what `subspace-relay-client feedback <link>` shows; it gives no version, so act on binding: yes only after they confirm\./,
    );
    expect(line).toMatch(/Without either, say you cannot read it here and ask them to paste or summarize their decision\./);
    expect(line).not.toMatch(/act only on binding: yes, and say you could not check/);
  });

  it("is short and generic", () => {
    expect(REVIEW_CARD_INSTRUCTIONS.length).toBeLessThan(2900);
    expect(REVIEW_CARD_INSTRUCTIONS).not.toMatch(/\/home\/|\/Users\/|localhost|127\.0\.0\.1/);
  });
});

describe("the tool description", () => {
  it("matches the instruction", () => {
    expect(showReviewTool.description).toMatch(/Markdown document/);
    expect(showReviewTool.description).toMatch(/File\(\)/);
  });

  it("has the instruction's triggers and exclusions", () => {
    const description = showReviewTool.description;
    for (const trigger of [/review/, /approve/, /reflect on/, /plan to approve before work is dispatched/, /after each revision/, /share link/]) {
      expect(description).toMatch(trigger);
      expect(REVIEW_CARD_INSTRUCTIONS).toMatch(trigger);
    }
    const not = description.slice(description.indexOf("Not for"));
    for (const word of ["code", "logs", "data files", "images", "config", "short answers", "edits", "running commands"]) {
      expect(not).toContain(word);
    }
    expect(REVIEW_CARD_INSTRUCTIONS).toMatch(/without its path or link/);
    for (const consent of [/anyone with the link can read it until it expires/, /ask once in one short line/, /revisions need no new ask/, /`url`.*uploads nothing/]) {
      expect(description).toMatch(consent);
    }
  });
});
