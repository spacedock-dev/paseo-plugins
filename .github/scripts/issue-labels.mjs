#!/usr/bin/env node
// Labels a new issue with the plugin its issue form names.
//
// The forms in .github/ISSUE_TEMPLATE/ ask which plugin an issue is about. Each plugin's
// option ends with its folder in parentheses, such as "Compass (compass)". This reads the
// answer under the form's "### Plugin" heading and adds the label `plugin: <folder>`,
// creating the label first if it is missing. An answer that names no plugin folder adds
// nothing, so "The repository itself" and an issue written without a form are left alone.
//
// Usage: node issue-labels.mjs
// Reads ISSUE (the issue number) and ISSUE_BODY from the environment, and runs `gh`, which
// needs GH_TOKEN with write access to issues and GH_REPO.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { listPlugins } from "./changed-plugins.mjs";

/** The first non-empty line under the "### Plugin" heading of an issue form body, or null. */
export function pluginAnswer(body) {
  const lines = (body ?? "").split(/\r?\n/);
  const heading = lines.findIndex((line) => /^###\s+Plugin\s*$/.test(line));
  if (heading === -1) return null;
  for (const line of lines.slice(heading + 1)) {
    if (line.startsWith("###")) return null;
    if (line.trim()) return line.trim();
  }
  return null;
}

/** The plugin folder the answer names, when it is one of `plugins`; otherwise null. */
export function pluginFolder(body, plugins) {
  const folder = /\(([a-z0-9][a-z0-9-]*)\)$/.exec(pluginAnswer(body) ?? "")?.[1];
  return folder && plugins.includes(folder) ? folder : null;
}

/** The label for a plugin folder. */
export function labelFor(folder) {
  return `plugin: ${folder}`;
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function main() {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const folder = pluginFolder(process.env.ISSUE_BODY, listPlugins(root));
  if (!folder) {
    console.log("The issue names no plugin folder; nothing to label.");
    return;
  }
  const label = labelFor(folder);
  try {
    gh(["label", "create", label, "--color", "1d76db", "--description", `About the ${folder} plugin`]);
  } catch {
    // The label already exists. Any other failure shows up when the label is added.
  }
  gh(["issue", "edit", String(process.env.ISSUE), "--add-label", label]);
  console.log(`Labelled issue #${process.env.ISSUE} "${label}".`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
