import assert from "node:assert/strict";
import { test } from "node:test";

import { labelFor, pluginAnswer, pluginFolder } from "./issue-labels.mjs";

const form = (answer) => `### Plugin\n\n${answer}\n\n### What happened?\n\nThe badge went away.\n`;

test("reads the answer under the Plugin heading", () => {
  assert.equal(pluginAnswer(form("Compass (compass)")), "Compass (compass)");
  assert.equal(pluginAnswer(form("Compass (compass)").replaceAll("\n", "\r\n")), "Compass (compass)");
});

test("a body without the heading, or with no answer under it, has no answer", () => {
  assert.equal(pluginAnswer("The badge went away."), null);
  assert.equal(pluginAnswer("### Plugin\n\n### What happened?\n\nx"), null);
  assert.equal(pluginAnswer(undefined), null);
});

test("names the folder in parentheses when it is a plugin", () => {
  const plugins = ["compass", "spacedock-review"];
  assert.equal(pluginFolder(form("Compass (compass)"), plugins), "compass");
  assert.equal(pluginFolder(form("Spacedock Review (spacedock-review)"), plugins), "spacedock-review");
});

test("answers that name no plugin folder name nothing", () => {
  const plugins = ["compass"];
  assert.equal(pluginFolder(form("The repository itself (CI, docs or tooling)"), plugins), null);
  assert.equal(pluginFolder(form("A new plugin"), plugins), null);
  assert.equal(pluginFolder(form("_No response_"), plugins), null);
  assert.equal(pluginFolder(form("Something (not-a-plugin)"), plugins), null);
  assert.equal(pluginFolder(form("Compass (compass) and more"), plugins), null);
});

test("the label carries the folder", () => {
  assert.equal(labelFor("compass"), "plugin: compass");
});
