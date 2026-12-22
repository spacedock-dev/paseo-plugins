import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { reasons, reasonText } from "../client/reasons";
import { levelReasons } from "../shared/levelReasons";

it("The reader has a disposition for every reason Compass publishes", () => {
  // A coordinated build can compare directly with Compass's Python-generated vocabulary.
  const file = process.env.COMPASS_VOCABULARY;
  const published = file ? JSON.parse(readFileSync(file, "utf8")).levelReasons : levelReasons;
  expect(Object.keys(reasons).sort()).toEqual([...published].sort());
});

// Board sentences without entry numbers. The card separately supplies the retry action.
it("The reader gets the board's sentences, blockers and deliberate silences", () => {
  const expected = {
    // drift/sentences.ts REASON_LINES
    "failed-check": ["sentence", "A check failed."],
    // Without published departure keys the reason supports no count.
    departure: ["sentence", "Compass found a departure."],
    // drift/sentences.ts REASON_LINES
    "pass-then-command": ["sentence", "A check passed, then a command ran after it."],
    // drift/sentences.ts REASON_LINES
    "pass-then-write": ["sentence", "A check passed, then files were written after it."],
    // drift/sentences.ts REASON_LINES
    "claim-contradicted": ["sentence", "The record contradicts what the agent said."],
    // drift/sentences.ts REASON_LINES
    "claim-not-shown": ["sentence", "The record read does not show what the agent said."],
    // drift/sentences.ts REASON_LINES
    "writes-outside-folders": ["sentence", "Some files were written outside the folders your intent names."],
    // drift/sentences.ts REASON_LINES
    "most-writes-outside-folders": ["sentence", "Most files were written outside the folders your intent names."],
    // drift/sentences.ts SILENT_REASONS
    "draft-unsaved": ["silent"],
    // drift/sentences.ts SILENT_REASONS
    "floor-met": ["silent"],
    // drift/sentences.ts SILENT_REASONS
    "no-reading": ["silent"],
    // drift/sentences.ts BLOCKER_LINES
    "no-passing-check": ["blocker", "No check has passed yet."],
    // drift/sentences.ts BLOCKER_LINES
    "check-not-recorded": ["blocker", "A check ran and its result was not recorded."],
    // drift/sentences.ts BLOCKER_LINES
    "background-run": ["blocker", "A check ran in the background, so its result is not known."],
    // drift/sentences.ts BLOCKER_LINES
    "command-after-pass": ["blocker", "A command that can change files ran after the last pass."],
    // drift/sentences.ts BLOCKER_LINES
    "pass-older-than-read": ["blocker", "The last pass is older than the work it would show."],
    // drift/sentences.ts BLOCKER_LINES
    "later-direction": ["blocker", "A later direction of yours is unsettled."],
    // drift/sentences.ts BLOCKER_LINES
    "entries-not-listed": ["blocker", "Some written files were counted and not listed."],
    // drift/sentences.ts BLOCKER_LINES
    "intent-names-no-folder": ["blocker", "Your intent names no folder, so where files went is not weighed."],
    // drift/sentences.ts BLOCKER_LINES
    "scan-incomplete": ["blocker", "The record was not read in full."],
    // drift/sentences.ts BLOCKER_LINES
    "line-not-shown-by-a-check": ["blocker", "A line of your intent is not shown by any check."],
    // drift/sentences.ts BLOCKER_LINES
    "outcome-not-reached": ["blocker", "Work against your intent was not reached at this stop."],
    // drift/sentences.ts BLOCKER_LINES
    "no-outcome-line": ["blocker", "No expected outcome line was saved."],
    // drift/sentences.ts BLOCKER_LINES
    "goal-unclear": ["blocker", "This goal is too vague to analyze against. Rewrite it with what should be true when the work is done, then try again."],
    // drift/sentences.ts BLOCKER_LINES
    "reading-malformed": ["blocker", "Part of the stored analysis could not be read."],
    // drift/sentences.ts BLOCKER_LINES
    "record-changed": ["blocker", "What this check read has changed since, so it shows no level."],
  };
  expect(reasons).toEqual(expected);
  for (const [token, [, sentence]] of Object.entries(expected)) {
    expect(reasonText(token), token).toBe(sentence);
  }
});
