#!/usr/bin/env node
// Lists the plugin folders CI should test, as a JSON array.
//
// A plugin is any top-level folder, not starting with a dot, that holds a
// package.json. When comparing with a base, a folder that still exists and
// held a package.json at the base counts too, so deleting a plugin's
// package.json fails its job instead of skipping it. A pull request tests the
// plugins whose files it changes; a
// change under .github/ tests every plugin. Anything else (a push to main, or no base to compare with) tests
// every plugin.
//
// Usage: node changed-plugins.mjs [base-ref]
// With GITHUB_OUTPUT set, also writes `plugins=<json>` there.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Top-level folders under `root`, not starting with a dot, that hold a package.json, sorted. */
export function listPlugins(root) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .filter((entry) => existsSync(join(root, entry.name, "package.json")))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Top-level folders under `root`, not starting with a dot, that held a
 * package.json at `base`, sorted. A folder deleted since is not listed.
 */
export function listPluginsAtBase(root, base) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .filter((entry) => existsInCommit(root, base, `${entry.name}/package.json`))
    .map((entry) => entry.name)
    .sort();
}

function existsInCommit(cwd, commit, path) {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}:${path}`], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * The plugins to test, given the plugin folders present now and the changed
 * paths (repository-relative, forward slashes). A plugin folder that no longer
 * exists is not in `plugins`, so deleting one tests nothing for it.
 */
export function pluginsToRun(plugins, changedFiles) {
  if (changedFiles.some((file) => file.startsWith(".github/"))) {
    return [...plugins];
  }
  const touched = new Set(changedFiles.map((file) => file.split("/")[0]));
  return plugins.filter((plugin) => touched.has(plugin));
}

// --no-renames lists both paths of a moved file, so the folder it left counts
// too; -z prints paths raw and NUL-separated, so git does not quote names with
// non-ASCII or special characters.
function changedFilesSince(base, cwd) {
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

function main() {
  const root = process.cwd();
  const base = process.argv[2];
  const plugins = listPlugins(root);
  const selected = base
    ? pluginsToRun(
        [...new Set([...plugins, ...listPluginsAtBase(root, base)])].sort(),
        changedFilesSince(base, root),
      )
    : plugins;
  const json = JSON.stringify(selected);
  console.log(json);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `plugins=${json}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
