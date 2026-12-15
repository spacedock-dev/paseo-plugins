import assert from "node:assert/strict";
import { test } from "node:test";

import { existingSubmissions, isCurrent, latestTag, parseVersion, sourceUrl, submissionBody } from "./registry-submit.mjs";

const CATEGORIES = [
  { slug: "daemon-management", label: "Daemon management" },
  { slug: "workspaces", label: "Workspaces" },
  { slug: "sidebar", label: "Sidebar" },
  { slug: "extras", label: "Extras" },
];

test("parseVersion takes X.Y.Z only", () => {
  assert.deepEqual(parseVersion("0.1.12"), [0, 1, 12]);
  assert.equal(parseVersion("0.2.0-rc.1"), null);
  assert.equal(parseVersion("v0.2.0"), null);
});

test("latestTag compares versions numerically and ignores other plugins", () => {
  const lines = [
    "aaa\trefs/tags/compass-v0.1.9",
    "bbb\trefs/tags/compass-v0.1.10",
    "ccc\trefs/tags/compass-v0.2.0-rc.1",
    "ddd\trefs/tags/spacedock-review-v9.0.0",
    "eee\trefs/tags/compass-extra-v5.0.0",
  ].join("\n");
  assert.deepEqual(latestTag(lines, "compass"), { tag: "compass-v0.1.10", version: "0.1.10", commit: "bbb" });
});

test("latestTag uses an annotated tag's peeled commit, in either line order", () => {
  const tagFirst = "tagobj\trefs/tags/compass-v0.1.2\ncommit\trefs/tags/compass-v0.1.2^{}";
  const peeledFirst = "commit\trefs/tags/compass-v0.1.2^{}\ntagobj\trefs/tags/compass-v0.1.2";
  assert.equal(latestTag(tagFirst, "compass").commit, "commit");
  assert.equal(latestTag(peeledFirst, "compass").commit, "commit");
});

test("latestTag returns null when the plugin has no release", () => {
  assert.equal(latestTag("aaa\trefs/tags/spacedock-review-v0.1.0", "compass"), null);
});

test("isCurrent matches the pinned tag or the pinned commit", () => {
  const release = { tag: "compass-v0.1.2", commit: "abc" };
  assert.equal(isCurrent({ artifact: { tag: "compass-v0.1.2", commit: "old" } }, release), true);
  assert.equal(isCurrent({ artifact: { tag: undefined, commit: "abc" } }, release), true);
  assert.equal(isCurrent({ artifact: { tag: "compass-v0.1.0", commit: "old" } }, release), false);
  assert.equal(isCurrent({}, release), false);
});

test("submissionBody reproduces the form's Markdown with the record's categories ticked", () => {
  const source = sourceUrl("compass", "compass-v0.1.2");
  assert.equal(source, "https://github.com/spacedock-dev/paseo-plugins/tree/compass-v0.1.2/compass");
  assert.equal(
    submissionBody(source, ["workspaces", "sidebar"], CATEGORIES),
    [
      "### Source",
      "",
      source,
      "",
      "### Categories",
      "",
      "- [ ] Daemon management",
      "- [x] Workspaces",
      "- [x] Sidebar",
      "- [ ] Extras",
      "",
    ].join("\n"),
  );
});

test("submissionBody refuses to change the main category or drop a retired one", () => {
  assert.throws(() => submissionBody("s", ["sidebar", "workspaces"], CATEGORIES), /main category is sidebar/);
  assert.throws(() => submissionBody("s", ["workspaces", "gone"], CATEGORIES), /no longer offers categories: gone/);
});

test("existingSubmissions matches the exact source URL, not a longer one", () => {
  const source = sourceUrl("compass", "compass-v0.1.2");
  const issues = [
    { number: 1, body: `### Source\n\n${source}\n\n### Categories` },
    { number: 2, body: `### Source\n\n${source}0\n` },
    { number: 3, body: "### Source\n\nhttps://github.com/spacedock-dev/paseo-plugins/tree/compass-v0.1.2/other\n" },
  ];
  assert.deepEqual(existingSubmissions(issues, source).map((issue) => issue.number), [1]);
});
