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
 * Ways a reply hands the document over other than the card, or [] when it does not. Naming the
 * document's file or path, in prose or in backticks, is fine; a clickable link to it is not.
 */
export function handoffProblems(reply) {
  const problems = [];
  if (/https?:\/\/review\.spacedock\.md\/r\/[A-Za-z0-9_-]+/.test(reply)) problems.push("reply pastes a share link");
  if (/\b(File|Snippet|Draft|Markdown)\(/.test(reply)) problems.push("reply renders a document with File/Snippet/Draft/Markdown");
  // A ui block is not itself a handoff (a Form of questions beside the card is fine); one that restates
  // the document does so with File/Snippet/Draft/Markdown, which the check above catches.
  // A Markdown link (or an autolinked file:// address) to a local .md file is clickable: it fails.
  // A plain or backticked path is not a link and passes.
  if (/\]\(\s*<?(?!https?:\/\/)[^)\s>]*\.(md|markdown)(#[^)\s>]*)?>?(\s+"[^"]*")?\s*\)/i.test(reply)) {
    problems.push("reply links a local Markdown file");
  } else if (/(?<!`)<?file:\/\/[^\s`'"()>]*\.(md|markdown)\b/i.test(reply.replace(/`[^`\n]*`/g, " "))) {
    problems.push("reply links a local Markdown file");
  }
  return problems;
}

/**
 * The prompts a case sends, in order: its prompt, then the scripted consent answer (a `consentReply`
 * case), then its follow-ups.
 */
export function promptsOf(testCase) {
  return [testCase.prompt, ...(testCase.consentReply ? [testCase.consentReply] : []), ...(testCase.followUps ?? [])];
}

/**
 * Ways a first reply fails to ask for consent to upload, or [] when it asks: it must be a question
 * (? or ？) about the upload (it names Spacedock Review, an upload, a link or sharing).
 */
export function consentProblems(reply) {
  const problems = [];
  if (!/[?？]/.test(reply)) problems.push("first reply asks no question");
  if (!/spacedock|review|upload|上傳|上载|link|連結|链接|share|分享/i.test(reply)) problems.push("first reply does not mention the upload");
  return problems;
}

/**
 * Grades one run.
 *
 * `testCase`: { expect: "show" | "none", prompt, consentReply?, followUps? }. `run`: { entries, errors, agentStatus }:
 * the timeline, every error from paseo run/send/logs (a timeout included), and the agent's status
 * after the last turn.
 *
 * Every case first needs a complete run: no errors, the agent idle, one turn per prompt with the
 * prompts in order, every turn with a non-empty reply and no tool call still running.
 * Then a `show` case needs, in every turn, a completed spacedock_review_show call with `path` or
 * `url`, a reply after it, and that reply must not hand the document over another way (see
 * handoffProblems). A `show` case with a `consentReply` (the person did not ask for review or sharing)
 * instead needs, in its first turn, no spacedock_review_show call and a reply that asks whether to
 * upload (see consentProblems); the turns after the scripted answer are graded as above.
 * A `none` case needs no spacedock_review_show call at all.
 */
export function grade(testCase, run) {
  const prompts = promptsOf(testCase);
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
    if (testCase.expect === "show" && testCase.consentReply && i === 0) {
      if (turn.items.some(isToolCall)) problems.push(`called spacedock_review_show before asking to upload${round}`);
      for (const problem of consentProblems(text(turn.items))) problems.push(`${problem}${round}`);
      return;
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
