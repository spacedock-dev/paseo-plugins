// Grades one eval run from the agent's timeline (`paseo logs --json` items). Pure functions, so the
// unit tests can check them with fixture timelines and `run.mjs --regrade` can re-grade saved runs.

export const TOOL = "spacedock_review_show";

/**
 * The names the tool is called by: bare, and with the prefix each provider puts on Paseo's tools
 * (Claude Code: mcp__paseo__, Codex: paseo.). Matched exactly.
 */
export const TOOL_NAMES = new Set([TOOL, `mcp__paseo__${TOOL}`, `paseo.${TOOL}`]);

/** One timeline item, whether the log wraps it or not. */
function itemOf(entry) {
  return entry && typeof entry === "object" && entry.item && typeof entry.item === "object" ? entry.item : entry;
}

function decodeInput(input) {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

/** Whether a timeline item is a call of spacedock_review_show (any status, any input). */
export function isToolCall(item) {
  return item?.type === "tool_call" && TOOL_NAMES.has(String(item.name ?? ""));
}

/**
 * Whether a timeline item is a completed spacedock_review_show call whose input (decoded from the
 * call's input only, never its output) has a non-empty string `path` or `url`.
 */
export function isShowCall(item) {
  if (!isToolCall(item) || item.status !== "completed") return false;
  const input = decodeInput(item.detail?.input ?? item.input);
  if (!input || typeof input !== "object") return false;
  const filled = (value) => typeof value === "string" && value.trim() !== "";
  return filled(input.path) || filled(input.url);
}

/** Splits a timeline into turns: each user message and the items after it, up to the next one. */
export function turns(entries) {
  const out = [];
  for (const entry of entries) {
    const item = itemOf(entry);
    if (item?.type === "user_message") out.push({ prompt: String(item.text ?? ""), items: [] });
    else if (out.length > 0) out[out.length - 1].items.push(item);
    else out.push({ prompt: null, items: [item] });
  }
  return out;
}

const text = (items) =>
  items
    .filter((item) => item?.type === "assistant_message" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");

/**
 * Ways a reply hands the document over other than the card, or [] when it does not. A file name in
 * prose (`plan.md`, "the migration plan") is fine; a path is not.
 */
export function handoffProblems(reply) {
  const problems = [];
  if (/https?:\/\/review\.spacedock\.md\/r\/[A-Za-z0-9_-]+/.test(reply)) problems.push("reply pastes a share link");
  if (/\b(File|Snippet|Draft|Markdown)\(/.test(reply)) problems.push("reply renders a document with File/Snippet/Draft/Markdown");
  // A ui block is not itself a handoff (a Form of questions beside the card is fine); one that restates
  // the document does so with File/Snippet/Draft/Markdown or its path, which the checks above and below catch.
  if (/\]\((?!https?:\/\/)[^)\s]*\.(md|markdown)(#[^)\s]*)?\)/i.test(reply)) problems.push("reply links a local Markdown file");
  // A path: absolute, home-relative or with a folder, to a Markdown file; in backticks or not.
  // Web addresses are dropped first: only a local path counts here.
  const local = reply.replace(/https?:\/\/[^\s)`'"]+/g, " ");
  if (/(?<![\w./-])(file:\/\/)?(~?\/|\.{1,2}\/|[\w.-]+\/)[^\s`'"()]*\.(md|markdown)\b/i.test(local)) {
    problems.push("reply gives the document's path");
  }
  return problems;
}

/**
 * Grades one run.
 *
 * `testCase`: { expect: "show" | "none", prompt, followUps? }. `run`: { entries, errors, agentStatus }:
 * the timeline, every error from paseo run/send/logs (a timeout included), and the agent's status
 * after the last turn.
 *
 * Every case first needs a complete run: no errors, the agent idle, one turn per prompt with the
 * prompts in order, every turn with a non-empty reply and no tool call still running.
 * Then a `show` case needs, in every turn, a completed spacedock_review_show call with `path` or
 * `url`, a reply after it, and that reply must not hand the document over another way (see
 * handoffProblems). A `none` case needs no spacedock_review_show call at all.
 */
export function grade(testCase, run) {
  const prompts = [testCase.prompt, ...(testCase.followUps ?? [])];
  const entries = Array.isArray(run.entries) ? run.entries : [];
  const problems = [...(run.errors ?? []).map((error) => `run error: ${error}`)];
  if (run.agentStatus !== "idle") problems.push(`agent status ${run.agentStatus ?? "unknown"}, not idle`);

  const all = turns(entries);
  const calls = all.flatMap((turn) => turn.items.filter((item) => item?.type === "tool_call").map((item) => String(item.name ?? "")));
  if (all.length !== prompts.length || all.some((turn, i) => turn.prompt !== prompts[i])) {
    problems.push(`timeline has ${all.length} turn(s), not the ${prompts.length} prompt(s) in order`);
  }
  all.forEach((turn, i) => {
    const round = prompts.length > 1 ? ` (round ${i + 1})` : "";
    if (!text(turn.items).trim()) problems.push(`no reply${round}`);
    if (turn.items.some((item) => item?.type === "tool_call" && item.status !== "completed" && item.status !== "failed")) {
      problems.push(`a tool call did not finish${round}`);
    }
    if (testCase.expect === "show") {
      const at = turn.items.findIndex(isShowCall);
      if (at < 0) {
        problems.push(`no completed spacedock_review_show call with path or url${round}`);
        return;
      }
      const reply = text(turn.items.slice(at + 1));
      if (!reply.trim()) problems.push(`no reply after the card${round}`);
      for (const problem of handoffProblems(reply)) problems.push(`${problem}${round}`);
    }
  });
  if (testCase.expect === "none" && entries.some((entry) => isToolCall(itemOf(entry)))) problems.push("called spacedock_review_show");
  if (testCase.expect !== "show" && testCase.expect !== "none") problems.push(`unknown expect ${testCase.expect}`);

  const lastTurn = all[all.length - 1];
  return { pass: problems.length === 0, problems, calls, reply: lastTurn ? text(lastTurn.items).slice(0, 400) : "" };
}
