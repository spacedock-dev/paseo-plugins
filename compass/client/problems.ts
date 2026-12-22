import type { Problem, Step } from "./types";

const problems = new Map<string, [string, string, "board"?]>([
  ["home-missing", ["Paseo can't find Compass home.", "Set PASEO_COMPASS_HOME to the Compass folder on the computer running Paseo's daemon."]],
  ["no-board", ["No Compass board answered.", "Start Compass on the computer running Paseo's daemon."]],
  ["update-compass", ["This version of Compass is too old for the plugin.", "Update Compass on the computer running Paseo."]],
  ["update-plugin", ["This board needs a newer plugin.", "Update the Compass plugin in Paseo."]],
  ["starting", ["The agent is starting.", "Compass will look for the session when the agent is ready."]],
  ["unsupported-provider", ["Compass can't check this kind of session yet.", "Open a Claude Code or Codex session."]],
  ["not-found", ["Compass has not found this session.", "Check that this session appears on the Compass board.", "board"]],
  ["ambiguous", ["Compass found more than one possible session.", "Check the session on the Compass board.", "board"]],
  ["retry", ["The session changed while Compass was reading it.", "Compass will read the session again shortly."]],
  ["forbidden", ["The board refused access.", "Check access on the Compass board.", "board"]],
  ["changed", ["The session, board or check settings changed.", "When the panel reloads, review What is sent before pressing Check progress again."]],
  ["unavailable", ["Compass is unavailable.", "Compass will read the session again shortly."]],
  ["invalid-request", ["Compass couldn't identify this session.", "Check the session on the Compass board.", "board"]],
  ["goals-off", ["Goals are off for this Compass run.", "Restart Compass without --no-annotations to turn goals back on."]],
  ["goal", ["Saved goal unavailable", "Check that Compass can read its saved goals."]],
  ["model-calls-paused", ["AI use is paused.", "Resume AI use on the Compass board.", "board"]],
  ["daily-cap", ["You reached the daily limit for checks.", "Wait for the next update."]],
  ["store-unavailable", ["Compass can't show the number of daily checks left.", "Check that Compass can read its saved settings."]],
  ["run-disabled", ["Checks are turned off for this run.", "Restart Compass with checks enabled."]],
  ["route", ["No check model is available.", "Check the model and sign-in on the Compass board.", "board"]],
  ["destination", ["Compass can't start a check because it can't name the destination for your goal and messages.",
    "Choose a CLI provider on the Compass board or follow the board's setup instructions.", "board"]],
]);

export function problem(state: string): Problem {
  const [reason, next, destination] = problems.get(state) ?? ["Compass couldn't read this session.", "Check the Compass board.", "board"];
  return state === "home-missing" || state === "no-board" ? { reason, next, setup: state } : { reason, next, destination };
}

export function time(seconds?: number | null) {
  if (seconds == null) return;
  const d = new Date(seconds * 1000);
  if (!Number.isFinite(d.getTime())) return;
  return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
}

export function policyProblem(reason: string | null, retryAt?: number) {
  switch (reason) {
    case "model-calls-paused": return { ...problem(reason), paused: true };
    case "daily-cap": {
      const limit = { ...problem(reason), dailyCap: true };
      const clock = time(retryAt);
      if (!clock || retryAt == null) return limit;
      const at = new Date(retryAt * 1000);
      const now = new Date();
      const day = at > now && at.toDateString() !== now.toDateString() ? " tomorrow" : "";
      return { ...limit, next: `You can check progress again at ${clock}${day}.` };
    }
    case "store-unavailable":
    case "run-disabled":
      return problem(reason);
  }
}

export function eligibilityStep(reason?: string | null) {
  switch (reason) {
    case "settling": return "Wait for the session to settle for a few seconds, then check progress again.";
    case "stop-settling": return "Wait a few seconds, then check progress again.";
    case "turn-stop":
    case "idle-unknown": return "Check progress while the session is working, or after it ends.";
    case "unobservable": return "Check progress while the session is working.";
    case "revision-after-end": return "Resume the session and let it do some work, then check progress again.";
  }
}

const review = "Review the messages on the Compass board.";
const boardActions = new Set(["resume-ai", "prompt-size", "show-more", "add-line"]);

// Only compare instruction sentences. Labels and message bodies can repeat verbatim.
export function cardAdvice(...published: (string | undefined)[]) {
  const seen = new Set<string>();
  function take(text: string) {
    // Leave separators on the following sentence and keep examples after
    // dotted abbreviations such as "e.g." with the instruction they explain.
    return text.split(/(?<=[.!?])(?<!\b\w\.\w\.)(?=\s)/).filter(part => {
      // The board step names the location and the local Keep offer omits it.
      const words = part.trimStart();
      const sentence = words === "If it doesn't, keep the goal on the Compass board."
        ? "If it doesn't, keep the goal." : words;
      if (seen.has(sentence)) return false;
      seen.add(sentence);
      return true;
    }).join("").trimStart();
  }
  for (const text of published) if (text) take(text);
  return take;
}

export function boardRecovery(text?: string) {
  return text?.split(/(?<=[.!?])\s+/).some(part =>
    /^(?:If it doesn't, keep the goal|Settle the direction) on the Compass board\b/.test(part) ||
    /^(?:Check|Open|Go to|On) the Compass board\b/.test(part) ||
    /^(?:Check|Review|Resume|Edit|Open|Use|Add|Raise|Lower) [^.!?]+ on the Compass board\b/.test(part));
}

// Only inspect server advice. Goal text, quotes and messages are never steps.
export function boardStep(step: Step): Step {
  const { kind, control, sentence } = step;
  const boardReview = !kind && (sentence.includes("keep the goal on the Compass board") || sentence.includes(review));
  const board = boardRecovery(sentence) || boardActions.has(kind ?? control ?? "") ||
    (!kind && /\b(?:on the board|(?:[Oo]n|[Oo]pen|[Cc]heck|to) the Compass board|Prompt size|[Uu]se Show more)\b/.test(sentence) &&
      !/\b(?:Paseo composer|board is unavailable)\b/i.test(sentence));
  return board ? { ...step, destination: "board", boardReview } : step;
}

export function reviewAdvice(step?: Step, error?: string) {
  const advice = step?.boardReview ? step.sentence : review;
  if (!error?.includes(review) && !error?.includes(advice)) return advice;
}
