import type { Problem } from "./types";

const problems = new Map<string, [string, string]>([
  ["home-missing", ["Paseo can't find Compass home.", "Set PASEO_COMPASS_HOME to the Compass folder on the computer running Paseo's daemon."]],
  ["no-board", ["No Compass board answered.", "Start Compass on the computer running Paseo's daemon."]],
  ["update-compass", ["This version of Compass is too old for the plugin.", "Update Compass on the computer running Paseo."]],
  ["update-plugin", ["This board needs a newer plugin.", "Update the Compass plugin in Paseo."]],
  ["starting", ["The agent is starting.", "Compass will look for the session when the agent is ready."]],
  ["unsupported-provider", ["Compass can't check this kind of session yet.", "Open a Claude Code or Codex session."]],
  ["not-found", ["Compass has not found this session.", "Check that this session appears on the Compass board."]],
  ["ambiguous", ["Compass found more than one possible session.", "Check the session on the Compass board."]],
  ["retry", ["The session changed while Compass was reading it.", "Compass will read the session again shortly."]],
  ["forbidden", ["The board refused access.", "Check access on the Compass board."]],
  ["changed", ["The session, board or check settings changed.", "When the panel reloads, review What is sent before pressing Check progress again."]],
  ["unavailable", ["Compass is unavailable.", "Compass will read the session again shortly."]],
  ["invalid-request", ["Compass couldn't identify this session.", "Check the session on the Compass board."]],
  ["goals-off", ["Goals are off for this Compass run.", "Restart Compass without --no-annotations to turn goals back on."]],
  ["goal", ["Saved goal unavailable", "Check that Compass can read its saved goals."]],
  ["model-calls-paused", ["AI use is paused.", "Resume AI use on the Compass board."]],
  ["daily-cap", ["You reached the daily limit for checks.", "Wait until tomorrow for another check."]],
  ["store-unavailable", ["Compass can't show the number of daily checks left.", "Check that Compass can read its saved settings."]],
  ["run-disabled", ["Checks are turned off for this run.", "Restart Compass with checks enabled."]],
  ["route", ["No check model is available.", "Check the model and sign-in on the Compass board."]],
]);

export function problem(state: string): Problem {
  const [reason, next] = problems.get(state) ?? ["Compass couldn't read this session.", "Check the Compass board."];
  return state === "home-missing" || state === "no-board" ? { reason, next, setup: state } : { reason, next };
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
      const clock = time(retryAt);
      if (!clock || retryAt == null) return problem(reason);
      const at = new Date(retryAt * 1000);
      const now = new Date();
      const day = at > now && at.toDateString() !== now.toDateString() ? " tomorrow" : "";
      return { ...problem(reason), next: `You can check progress again at ${clock}${day}.` };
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
