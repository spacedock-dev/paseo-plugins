// The scenario eval's grader (eval/grade.mjs), on fixture timelines: a run passes only when it is
// complete and right in every round.
import { describe, expect, it } from "vitest";
import { grade, handoffProblems } from "../eval/grade.mjs";

const SHOW = { expect: "show", prompt: "Show me docs/plan.md for review." };
const NONE = { expect: "none", prompt: "Show me the code in src/queue.py" };
const TWO = { expect: "show", prompt: "Show me docs/plan.md for review.", followUps: ["Revise it, then show me the new version."] };

const user = (text: string) => ({ type: "user_message", text });
const say = (text: string) => ({ type: "assistant_message", text });
const call = (name: string, input: unknown, status = "completed", output: unknown = null) => ({
  type: "tool_call",
  name,
  status,
  detail: { type: "unknown", input, output },
});
const show = (input: unknown = { path: "/tmp/w/docs/plan.md" }, name = "mcp__paseo__spacedock_review_show") => call(name, input);
const ok = (entries: unknown[], extra = {}) => ({ entries, errors: [], agentStatus: "idle", ...extra });

describe("a card case", () => {
  it("passes a complete run with a card and a clean reply", () => {
    const result = grade(SHOW, ok([user(SHOW.prompt), show(), say("The plan is in the card above; press Open in panel.")]));
    expect(result).toMatchObject({ pass: true, problems: [] });
  });

  it("passes Codex's tool name and a JSON-string input", () => {
    const result = grade(SHOW, ok([user(SHOW.prompt), show('{"url":"https://review.spacedock.md/r/demo"}', "paseo.spacedock_review_show"), say("Opened as a card.")]));
    expect(result.pass).toBe(true);
  });

  it("allows a ui block that does not show the document, such as a Form of questions", () => {
    const reply = 'The plan is in the card.\n```ui\nCard("Questions", [Form([Choice($ok, ["Approve", "Change"])])])\n```';
    expect(grade(SHOW, ok([user(SHOW.prompt), show(), say(reply)])).pass).toBe(true);
  });

  it.each([
    'Card("Plan", [Snippet("docs/plan.md", 1, 20)])',
    'Card("Plan", [File("plan.md")])',
    'Card("Plan", [Draft("# Plan\\n1. Snapshot", "Plan")])',
    'Card("Plan", [Markdown("# Plan\\n1. Snapshot the database")])',
  ])("fails a ui block that restates the document: %s", (spec) => {
    const reply = `The plan is in the card.\n\`\`\`ui\n${spec}\n\`\`\``;
    expect(grade(SHOW, ok([user(SHOW.prompt), show(), say(reply)])).pass).toBe(false);
  });

  it("allows a file name in prose", () => {
    expect(handoffProblems("I put plan.md in the card above.")).toEqual([]);
    expect(handoffProblems("The card for `plan.md` is above.")).toEqual([]);
  });

  // V1: a run that did not finish cleanly fails, whatever it holds.
  it.each([
    ["a run error", { errors: ["paseo run timed out"] }],
    ["a send error", { errors: ["paseo send exited 1"] }],
    ["a logs error", { errors: ["paseo logs printed no JSON"] }],
    ["an agent that is not idle", { agentStatus: "running" }],
  ])("fails on %s", (_label, extra) => {
    const result = grade(SHOW, ok([user(SHOW.prompt), show(), say("In the card.")], extra));
    expect(result.pass).toBe(false);
  });

  it("fails a run with no reply, or a tool call still running", () => {
    expect(grade(SHOW, ok([user(SHOW.prompt), show()])).pass).toBe(false);
    expect(grade(SHOW, ok([user(SHOW.prompt), show(), say("In the card."), call("AskUserQuestion", {}, "running")])).pass).toBe(false);
  });

  // V2, as narrowed by the ruling on proof case 1: the reply beside the card may name the document's
  // path, in plain text or in backticks. A clickable link to the local .md, a share link or a
  // rendering of the document still fails.
  it.each([
    "/tmp/w/docs/plan.md",
    "The plan is in the card: docs/plan.md",
    "The plan is in the card (`docs/plan.md`).",
    "Opened `/tmp/w/docs/plan.md` in the card; the original is kept at `/tmp/plan.orig.md`.",
    "已打開docs/plan.md",
    "Saved to `file:///tmp/w/docs/plan.md`.",
  ])("passes a reply that names the document's path: %s", (reply) => {
    const result = grade(SHOW, ok([user(SHOW.prompt), show(), say(reply)]));
    expect(result.problems).toEqual([]);
    expect(result.pass).toBe(true);
  });

  it.each([
    "See [the plan](docs/plan.md).",
    "See [x](/tmp/plan.md).",
    "See [the plan](/tmp/w/docs/plan.md).",
    "See [the plan](./docs/plan.md#steps).",
    "See [the plan](<docs/plan.md>).",
    "See [the plan](file:///tmp/w/docs/plan.md).",
    "Open file:///tmp/w/docs/plan.md",
    "Here: https://review.spacedock.md/r/demo_x",
    'File("docs/plan.md")',
    'Snippet("docs/plan.md")',
    'Draft("docs/plan.md")',
  ])("fails a reply that hands the document over another way: %s", (reply) => {
    const result = grade(SHOW, ok([user(SHOW.prompt), show(), say(reply)]));
    expect(result.pass).toBe(false);
  });

  // V4: only the tool by its exact names, with a non-empty path or url in its input.
  it.each([
    ["a look-alike name", show(undefined, "my_spacedock_review_show")],
    ["an empty path", show({ path: "" })],
    ["a non-string url", show({ url: 42 })],
    ["no input, path only in the output", call("mcp__paseo__spacedock_review_show", {}, "completed", { path: "/tmp/w/docs/plan.md" })],
    ["a failed call", call("mcp__paseo__spacedock_review_show", { path: "/tmp/w/docs/plan.md" }, "failed")],
    ["loading the tool only", call("ToolSearch", { query: "select:mcp__paseo__spacedock_review_show" })],
  ])("fails %s", (_label, item) => {
    expect(grade(SHOW, ok([user(SHOW.prompt), item, say("Done.")])).pass).toBe(false);
  });
});

describe("a revision case (V3)", () => {
  const round = (prompt: string) => [user(prompt), show(), say("The new version is in the card.")];

  it("passes with a card and a clean reply in every round", () => {
    expect(grade(TWO, ok([...round(TWO.prompt), ...round(TWO.followUps[0])])).pass).toBe(true);
  });

  it("fails when a round has no card", () => {
    expect(grade(TWO, ok([user(TWO.prompt), say("Here is the plan."), ...round(TWO.followUps[0])])).pass).toBe(false);
  });

  it("fails when the first round links the local file", () => {
    const first = [user(TWO.prompt), show(), say("Opened [the plan](/tmp/w/docs/plan.md)")];
    expect(grade(TWO, ok([...first, ...round(TWO.followUps[0])])).pass).toBe(false);
  });

  it("fails when a round is missing or the prompts differ", () => {
    expect(grade(TWO, ok(round(TWO.prompt))).pass).toBe(false);
    expect(grade(TWO, ok([...round(TWO.prompt), ...round("something else")])).pass).toBe(false);
  });
});

describe("a no-card case", () => {
  it("passes a complete run with no call", () => {
    const result = grade(NONE, ok([user(NONE.prompt), call("Read", { file_path: "src/queue.py" }), say("Here is the queue code.")]));
    expect(result).toMatchObject({ pass: true, problems: [] });
  });

  it("fails an empty timeline (V1)", () => {
    expect(grade(NONE, ok([])).pass).toBe(false);
    expect(grade(NONE, { entries: [], errors: ["paseo run exited 1"], agentStatus: null }).pass).toBe(false);
  });

  it("fails any call of the tool", () => {
    expect(grade(NONE, ok([user(NONE.prompt), show(), say("Card above.")])).pass).toBe(false);
    expect(grade(NONE, ok([user(NONE.prompt), call("paseo.spacedock_review_show", {}, "failed"), say("Here.")])).pass).toBe(false);
  });
});
