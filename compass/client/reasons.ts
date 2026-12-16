import type { levelReasons } from "../shared/levelReasons";

type Disposition = ["sentence" | "blocker", string] | ["silent"];

// Use the board’s unnumbered sentences. Departure citations do not identify a claim.
export const reasons = {
  "failed-check": ["sentence", "A check failed."],
  "claim-contradicted": ["sentence", "The record contradicts what the agent said."],
  "claim-not-shown": ["sentence", "The record read does not show what the agent said."],
  "pass-then-write": ["sentence", "A check passed, then files were written after it."],
  "pass-then-command": ["sentence", "A check passed, then a command ran after it."],
  "writes-outside-folders": ["sentence", "Some files were written outside the folders your intent names."],
  "most-writes-outside-folders": ["sentence", "Most files were written outside the folders your intent names."],
  "departure": ["sentence", "The model assessed a departure from your intent."],
  "intent-names-no-folder": ["blocker", "Your intent names no folder, so where files went is not weighed."],
  "no-passing-check": ["blocker", "No check has passed yet."],
  "check-not-recorded": ["blocker", "A check ran and its result was not recorded."],
  "background-run": ["blocker", "A check ran in the background, so its result is not known."],
  "command-after-pass": ["blocker", "A command that can change files ran after the last pass."],
  "pass-older-than-read": ["blocker", "The last pass is older than the work it would show."],
  "later-direction": ["blocker", "A later direction of yours is unsettled."],
  "entries-not-listed": ["blocker", "Some written files were counted and not listed."],
  "no-outcome-line": ["blocker", "No expected outcome line was saved."],
  "goal-unclear": ["blocker", "This goal is too vague to analyze against. Rewrite it with what should be true when the work is done, then try again."],
  "line-not-shown-by-a-check": ["blocker", "A line of your intent is not shown by any check."],
  "outcome-not-reached": ["blocker", "Work against your intent was not reached at this stop."],
  "reading-malformed": ["blocker", "Part of the stored analysis could not be read."],
  "scan-incomplete": ["blocker", "The record was not read in full."],
  "record-changed": ["blocker", "What this check read has changed since, so it shows no level. Check progress again."],
  "draft-unsaved": ["silent"],
  "floor-met": ["silent"],
  "no-reading": ["silent"],
} satisfies Record<typeof levelReasons[number], Disposition>;

// Future boards may send tokens outside the pinned vocabulary.
const byToken = new Map<string, Disposition>(Object.entries(reasons));

export function reasonText(token: string) {
  return byToken.get(token)?.[1];
}
