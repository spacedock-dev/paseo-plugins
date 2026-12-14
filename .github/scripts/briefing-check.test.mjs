import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { optedOut, staleBriefings } from "./briefing-check.mjs";

test("code change without a briefing change is stale", () => {
  assert.deepEqual(staleBriefings(["review"], ["review/client/home.tsx"]), ["review"]);
  assert.deepEqual(staleBriefings(["review"], ["review/index.server.ts"]), ["review"]);
  assert.deepEqual(staleBriefings(["review"], ["review/shared/features.ts"]), ["review"]);
});

test("code change with a briefing change passes", () => {
  assert.deepEqual(staleBriefings(["review"], ["review/server/api.ts", "review/BRIEFING.md"]), []);
});

test("changes outside the plugin's code pass", () => {
  assert.deepEqual(
    staleBriefings(["review"], ["review/test/a.test.ts", "review/design/x.png", "review/OVERVIEW.md", "review/package.json", "README.md"]),
    [],
  );
});

test("a nested folder named like a code folder is not code", () => {
  assert.deepEqual(staleBriefings(["review"], ["review/design/client/x.png"]), []);
});

test("only plugins with a briefing are checked, each on its own", () => {
  assert.deepEqual(staleBriefings(["a", "b"], ["a/client/x.tsx", "b/client/y.tsx", "b/BRIEFING.md", "c/client/z.tsx"]), ["a"]);
});

test("the opt-out line", () => {
  assert.equal(optedOut("Fixes a typo.\n\nBriefing: no change\n"), true);
  assert.equal(optedOut("briefing: No Change"), true);
  assert.equal(optedOut("  Briefing:  no change, test only"), true);
  assert.equal(optedOut("The briefing: no change needed? maybe"), false);
  assert.equal(optedOut(""), false);
  assert.equal(optedOut(undefined), false);
});

test("the pull request template does not opt out of the check", () => {
  const template = readFileSync(new URL("../PULL_REQUEST_TEMPLATE.md", import.meta.url), "utf8");
  assert.equal(optedOut(template), false);
});
