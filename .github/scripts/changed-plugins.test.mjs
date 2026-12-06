import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { listPlugins, pluginsToRun } from "./changed-plugins.mjs";

const script = fileURLToPath(new URL("./changed-plugins.mjs", import.meta.url));

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function write(root, path, text = "x\n") {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

// A throwaway repository with two plugins and a README, committed once.
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "changed-plugins-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "test");
  write(root, "README.md");
  write(root, ".github/workflows/ci.yml");
  write(root, "alpha/package.json", "{}\n");
  write(root, "alpha/src/index.ts");
  write(root, "beta/package.json", "{}\n");
  write(root, "beta/src/index.ts");
  write(root, "docs/notes.md"); // a folder without package.json is not a plugin
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

function run(root, base = "main") {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "change");
  return JSON.parse(execFileSync("node", [script, base], { cwd: root, encoding: "utf8" }));
}

test("one plugin changed runs that plugin", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, "alpha/src/index.ts", "changed\n");
  assert.deepEqual(run(root), ["alpha"]);
});

test("two plugins changed runs both", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, "alpha/src/index.ts", "changed\n");
  write(root, "beta/src/new.ts");
  assert.deepEqual(run(root), ["alpha", "beta"]);
});

test("only README changed runs none", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, "README.md", "changed\n");
  assert.deepEqual(run(root), []);
});

test("a change under .github/ runs every plugin", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, ".github/workflows/ci.yml", "changed\n");
  assert.deepEqual(run(root), ["alpha", "beta"]);
});

test("a deleted plugin folder runs nothing for it", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  git(root, "rm", "-q", "-r", "beta");
  assert.deepEqual(run(root), []);
});

test("a deleted package.json with other files left runs that plugin", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  git(root, "rm", "-q", "beta/package.json");
  assert.deepEqual(run(root), ["beta"]);
});

test("a whole plugin folder deleted runs nothing", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  git(root, "rm", "-q", "-r", "alpha");
  assert.deepEqual(run(root), []);
});

test("a new plugin folder is picked up and run", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, "gamma/package.json", "{}\n");
  write(root, "gamma/index.ts");
  assert.deepEqual(run(root), ["gamma"]);
});

test("no base runs every plugin", (t) => {
  const root = repo(t);
  const out = execFileSync("node", [script], { cwd: root, encoding: "utf8" });
  assert.deepEqual(JSON.parse(out), ["alpha", "beta"]);
});

test("pluginsToRun ignores files outside plugin folders", () => {
  assert.deepEqual(pluginsToRun(["alpha"], ["LICENSE", "docs/a.md", "alphabet/x"]), []);
});

test("listPlugins skips dot folders and folders without package.json", (t) => {
  const root = repo(t);
  write(root, ".hidden/package.json", "{}\n");
  assert.deepEqual(listPlugins(root), ["alpha", "beta"]);
});

test("a file moved between two plugins runs both", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  git(root, "mv", "alpha/src/index.ts", "beta/src/moved.ts");
  assert.deepEqual(run(root), ["alpha", "beta"]);
});

test("a file moved out of .github/ runs every plugin", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  git(root, "mv", ".github/workflows/ci.yml", "ci.yml");
  assert.deepEqual(run(root), ["alpha", "beta"]);
});

test("a non-ASCII file name runs its plugin", (t) => {
  const root = repo(t);
  git(root, "checkout", "-q", "-b", "pr");
  write(root, "beta/café.md");
  assert.deepEqual(run(root), ["beta"]);
});
