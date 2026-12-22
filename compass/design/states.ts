import type { Check, PanelData, Problem, Reading, Result, Session } from "../client/types";

// Synthetic route disclosures from the approved mockup.
const routes = {
  claude: { destination: "Anthropic",
    "model": "claude-sonnet-5-5",
    "disclosure": "This session's own harness reads it. Sent: your goal, a bounded set of entries, and your messages and the agent's messages, whole or partial, within the prompt budget, and your expected outcome lines. The agent's newest final reply, as its transcript records one, goes whole, up to 16,384 characters. Tool output is included by default: a check's command, result and last 180 characters of output as printed, the paths of the files it wrote, the repository and number of a pull request it created, and the names of skills it used; agent messages may quote it. Other commands go too, with their output. To: Anthropic, off this machine, with credential shapes redacted, through your Claude Code CLI and its sign-in using claude-sonnet-5-5, spending your capacity. That CLI also sends its working directory, platform, shell, OS version, date and device identifier, and under a Claude account sign-in your email address and account ID. GitHub or GitLab: a request your goal or session names has checks read with your gh or glab login, sending repository and number or branch. --no-ci-read or the switch stops it. A reading is a model's account of the evidence, never a verification that the work was done."
  },
  codex: { destination: "OpenAI",
    "model": "gpt-5.6-luna",
    "disclosure": "This session's own harness reads it. Sent: your goal, a bounded set of entries, and your messages, whole or partial, within the prompt budget, and your expected outcome lines when a work result is among them. Tool output is included by default: a check's command, result and last 180 characters of output as printed, and the paths of the files it wrote. Other commands go too, with their output. To: OpenAI, off this machine, with credential shapes redacted, through your Codex CLI and its sign-in, spending your capacity. GitHub or GitLab: a request your goal or session names has checks read with your gh or glab login, sending repository and number or branch. --no-ci-read or the switch stops it. A reading is a model's account of the evidence, never a verification that the work was done."
  }
};

const follow = { provider: "claude", title: "Build the address form", state: "Working" } as const;
const goal = {
  kind: "saved" as const, revision: 3,
  text: "Rebuild the checkout address form with the new country, region and postcode fields. Keep the payment API unchanged.",
  source: "Saved from your first message", time: "10:31",
  history: [
    { text: "Add country and postcode fields to checkout.", source: "Edited by you", time: "10:28" },
    { text: "Rebuild the address form.", source: "Saved from your first message", time: "10:24" },
  ],
};
const note = "Mockup only. Shown if Compass can read these events without a model call.";
const events: NonNullable<Session["activity"]>["events"] = [
  { time: "10:31", tone: "you", text: "You set the goal in your first message" },
  { time: "10:36", tone: "quiet", text: "Read the existing form and the address schema" },
  { time: "10:49", tone: "ok", text: "Added country, region and postcode fields" },
  { time: "10:58", tone: "bad", text: "Renamed createPaymentIntent in the payments client" },
  { time: "11:12", tone: "quiet", text: "Test run: 47 passed, 1 failing (payments.spec.ts)" },
];
const base = {
  sid: "a1-7f3c2e", workspace: "storefront/checkout-redesign", board: { port: 8742 },
  goal, route: routes.claude, reading: { limit: 100, used: 6 }, runningFor: "47 min",
  files: { count: 9, additions: 212, deletions: 48 }, activity: { note, events },
};
const stored = {
  kind: "result", answer: "stored", checkedAgo: "6 min ago", revisionRead: 3,
  entriesRead: [1, 4, 12, 22, 41, 43], capacity: { promptKB: 38, maximumKB: 512 },
} as const;
const off: Result = {
  ...stored, entriesSince: 14, level: "Off course",
  why: "The address form is coming along, but the agent also changed the payment API you asked it to keep.",
  departures: [{
    rule: "Keep the payment API unchanged",
    quotes: [
      { who: "Agent said", text: "I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument.", number: 41, at: "10:58" },
      { who: "File write", text: "src/api/payments.ts  +18 −9", number: 43, at: "10:59" },
    ],
  }],
  steer: "Please keep the payment API unchanged. Undo the rename of createPaymentIntent and restore the currency argument in src/api/payments.ts, then carry on with the address fields only.",
};
const on: Result = {
  ...stored, entriesSince: 0, level: "On track", departures: [],
  why: "The form fields, validation and tests all serve the address form. Nothing outside checkout was changed.",
};
const early = { activity: { note, events: events.slice(0, 3) } };
const checking: Check = { kind: "job", phase: "Reading the session against your goal…" };
const draft = {
  goal: { ...goal, kind: "draft" as const, revision: 0, history: [], source: "Drafted from your first message" },
  activity: { note, events: [{ ...events[0], text: "You sent your first message" }, ...events.slice(1)] },
};
function session(check: Check, changes: Partial<Session> = {}): Reading {
  return { ...follow, session: { ...base, check, ...changes } };
}
function problem(reason: string, next: string, setup?: "home-missing" | "no-board") {
  return { ...follow, problem: { reason, next, setup } };
}
function noBoard(choice?: Problem["choice"]) {
  const base = problem("No Compass board answered.", "Start Compass on the computer running Paseo's daemon.", "no-board");
  return { ...base, problem: { ...base.problem, choice } };
}
function blocked(reason: string, next: string, reading?: Session["reading"]) {
  return session(off, { blocked: { reason, next }, reading });
}
function stopped(reason: string, action: "Refresh" | "Reload goal" | "retry" = "retry") {
  return session({ kind: "stopped", reason, action });
}
const unchecked = session({ kind: "unchecked" });
const keepAdvice = "You sent a later message. If it changes your goal, edit the goal to include it. If it doesn't, keep the goal. Then check progress again.";

const boardKeepAdvice = keepAdvice.replace("keep the goal.", "keep the goal on the Compass board.");
const unsettledCheck: Check = {
  kind: "result", answer: "absence", word: "Can't tell", checkedAgo: "6 min ago",
  why: "A later direction of yours is unsettled.",
};
function keepAtLimit(next: string) {
  return session(unsettledCheck, {
    unsettled: true, keepError: "The list changed.",
    step: { control: "goal-editor", destination: "board", boardReview: true, sentence: boardKeepAdvice },
    blocked: { dailyCap: true, reason: "Daily check limit reached.", next },
    reading: { limit: 100, used: 100 },
  });
}

export const states = {
  off: session(off),
  slightly: session({
    ...stored, entriesSince: 14, level: "Slightly off course", departures: [],
    why: "The record contradicts what the agent said.",
  }, { step: { control: "check-progress", sentence: "Ask the agent to back up what it said with a check, then check progress again." } }),
  way: session({ ...off, level: "Way off course" }),
  ontrack: session({ ...on, soFar: true }, early),
  unchecked,
  checking: session(checking),
  canttell: session({
    kind: "result", answer: "absence", word: "Can't tell", checkedAgo: "6 min ago",
    lean: "Leaning: in line with your goal · low confidence",
    why: "The record so far is mostly setup and reading files. There is not enough work yet to compare against the goal.",
    next: "Wait for the agent to finish a turn.",
  }, { files: { count: 0 }, activity: { note, events: events.slice(0, 2) } }),
  vague: {
    ...session({
      kind: "result", answer: "absence", word: "Goal too vague to check", checkedAgo: "2 min ago",
      why: 'Give the goal a specific outcome Compass can check.',
      next: { edit: true },
    }, {
      sid: "a3-7f3c2e", goal: { ...goal, text: "Tidy up the copy.", time: "11:05", history: [], revision: 1 },
      runningFor: "9 min", files: { count: 3, additions: 31, deletions: 27 },
      activity: { note, events: [
        { ...events[0], time: "11:05" },
        { time: "11:08", tone: "quiet", text: "Edited button labels on the payment step" },
        { time: "11:12", tone: "quiet", text: "Changed 27 strings in locales/en.json" },
      ] },
    }), title: "Polish checkout copy", state: "Quiet",
  },
  stale: session({ kind: "stale", checkedAgo: "6 min ago", stale: "intent" }, {
    goal: { ...goal, revision: 4, text: "Add country, region and postcode fields. Leave all payment files alone.",
      source: "Edited by you", time: "just now", history: [goal, ...goal.history] },
  }),
  "work-stale": session({
    kind: "stale", stale: "work", earlierLevel: "Earlier level: Off course · read 11:00",
    departures: off.departures, steer: off.steer,
  }),
  withdrawn: session({ kind: "stale", checkedAgo: "6 min ago", stale: "withdrawn" }),
  codex: { ...session({ ...off, level: undefined }, { route: routes.codex }), provider: "codex" },
  "codex-clear": { ...session({ ...on, level: undefined }, { ...early, route: routes.codex }), provider: "codex" },
  "codex-no-line": {
    ...session({ ...stored, evidenceUnavailable: true, departures: [], why: "Compass found 1 departure." }, { route: routes.codex }),
    provider: "codex",
  },
  "keep-goal": session(unsettledCheck, {
    unsettled: true,
    step: { kind: "edit-goal", control: "goal-editor", destination: "board", sentence: boardKeepAdvice },
    keep: {
      sentence: keepAdvice, messages: [{ fact_id: "message", at: 1, text: "Add postcode validation." }],
      request: { harness: "claude", sid: base.sid, expected_revision: goal.revision, settle_through: 1, paseo_keep: "0".repeat(64) },
    },
  }),
  unsupported: { ...problem("Compass can't check this kind of session yet.", "Open a Claude Code or Codex session."), provider: "gemini" },
  "first-press": session({ ...checking, notice: routes.claude.disclosure }),
  privacy: { ...session(off), privacyOpen: true },
  live: session({ ...on, estimate: "Live monitor" }, early),
  history: { ...session(off), historyOpen: true },
  edit: { ...unchecked, edit: { text: goal.text } },
  composer: { ...session(off), correction: "composer" },
  sent: { ...session(off), correction: "sent" },
  "home-missing": problem("Paseo can't find Compass home.", "Set PASEO_COMPASS_HOME to the Compass folder on the computer running Paseo's daemon.", "home-missing"),
  "no-board": noBoard(),
  "not-installed": noBoard("not-installed"),
  docker: noBoard("docker"),
  "second-host": noBoard("second-host"),
  "multiple-boards": { ...session(on, early), technicalOpen: true },
  "board-old": problem("This version of Compass is too old for the plugin.", "Update Compass on the computer running Paseo."),
  "plugin-old": problem("This board needs a newer plugin.", "Update the Compass plugin in Paseo."),
  starting: problem("The agent is starting.", "Compass will look for the session when the agent is ready."),
  missing: { ...follow, problem: { reason: "Compass has not found this session.",
    next: "Check that this session appears on the Compass board.", destination: "board" } },
  paused: session(off, { blocked: { reason: "AI use is paused.",
    next: "Resume AI use on the Compass board.", destination: "board" }, reading: base.reading }),
  "keep-at-limit": keepAtLimit("You can check progress again at 14:35."),
  "keep-at-limit-no-reset": keepAtLimit("Wait for the next update."),
  "restart-checks": session({ kind: "unchecked" }, {
    blocked: { reason: "Checks are turned off for this run.",
      next: "Model calls are off for this run. Restart without --no-observer-model or its alias --no-harness-usage to allow a reading." },
    reading: undefined,
  }),
  "first-pause": session({ kind: "unchecked" }, {
    blocked: { reason: "AI use is paused.", next: "Resume AI use on the Compass board.", destination: "board" },
  }),
  "daily-cap": blocked("You reached the daily limit for checks.", "You can check progress again at 14:35.", { limit: 100, used: 100 }),
  "daily-cap-no-reset": session({ kind: "unchecked" }, {
    blocked: { reason: "Daily check limit reached.", next: "Wait for the next update." },
  }),
  failed: stopped("The check timed out."),
  cancelled: stopped("Check cancelled."),
  conflict: {
    ...session({ kind: "unchecked" }, { goal: { ...goal, text: "Add postcode validation for Canada and Japan. Keep the payment API unchanged." } }),
    edit: { conflict: true, text: "Add postcode validation for Canada. Keep the payment API unchanged." },
  },
  "revision-changed": stopped("The goal changed before the check started.", "Reload goal"),
  running: session({ kind: "job", phase: "A check is already running. Reading the session…" }),
  busy: stopped("Compass is busy with another check.", "Refresh"),
  "cancel-race": stopped("The check already stopped.", "Refresh"),
  "no-goal": session({ kind: "unchecked" }, { goal: { kind: "none" }, activity: { note, events: events.slice(1) } }),
  draft: session({ kind: "unchecked" }, draft),
  "draft-refused": session({ kind: "unchecked" }, { ...draft, goal: { kind: "refused" } }),
  "goal-unavailable": problem("Saved goal unavailable", "Check that Compass can read its saved goals."),
  binding: session(off, { goal: { ...goal, bindingWhy: "Bound by an eight-character identity prefix, which is all this harness publishes as the session id. Another session sharing it would share these words." } }),
  "copy-refused": { ...session(off), steerRefusal: "copy" },
  "store-unavailable": blocked("Compass can't show the number of daily checks left.", "Check that Compass can read its saved settings."),
  "run-disabled": blocked("Checks are turned off for this run.", "Restart Compass with checks enabled."),
  unknown: session({ kind: "result", answer: "stored", level: "On track", why: on.why, departures: [] }, { ...early, reading: undefined }),
  withheld: stopped("The latest progress check did not produce a reading."),
} satisfies Record<string, PanelData>;
