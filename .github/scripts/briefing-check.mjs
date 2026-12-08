#!/usr/bin/env node
// Checks that a pull request which changes a plugin's code also updates that
// plugin's BRIEFING.md, or says it needs no update.
//
// A plugin with a BRIEFING.md is checked. Its code is index.client.tsx,
// index.server.ts and everything under client/, server/ and shared/. When a pull
// request changes any of those and not BRIEFING.md, the pull request body must
// hold a line "Briefing: no change" (any case), or the check fails.
//
// Usage: node briefing-check.mjs <base-ref>
// The pull request body comes from the PR_BODY environment variable.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CODE = [/^index\.client\.tsx$/, /^index\.server\.ts$/, /^client\//, /^server\//, /^shared\//];

/** True when the body holds a line saying the briefing needs no update. */
export function optedOut(body) {
  return /^\s*briefing:\s*no change\b/im.test(body ?? "");
}

/**
 * The plugins whose code changed while their BRIEFING.md did not, sorted.
 * `plugins` are folder names that hold a BRIEFING.md; `changedFiles` are
 * repository-relative paths with forward slashes.
 */
export function staleBriefings(plugins, changedFiles) {
  return plugins
    .filter((plugin) => {
      const inside = changedFiles
        .filter((file) => file.startsWith(`${plugin}/`))
        .map((file) => file.slice(plugin.length + 1));
      const codeChanged = inside.some((file) => CODE.some((pattern) => pattern.test(file)));
      return codeChanged && !inside.includes("BRIEFING.md");
    })
    .sort();
}

function main() {
  const base = process.argv[2];
  if (!base) {
    console.log("No base to compare with; nothing to check.");
    return;
  }
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const changed = execFileSync("git", ["diff", "--name-only", base, "HEAD"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const plugins = [...new Set(changed.map((file) => file.split("/")[0]))].filter((dir) =>
    existsSync(join(root, dir, "BRIEFING.md")),
  );
  const stale = staleBriefings(plugins, changed);
  if (stale.length === 0) {
    console.log("Every changed plugin's BRIEFING.md is up to date.");
    return;
  }
  if (optedOut(process.env.PR_BODY)) {
    console.log(`Code changed in ${stale.join(", ")} without a BRIEFING.md change; the pull request says "Briefing: no change".`);
    return;
  }
  console.error(
    `Code changed in ${stale.join(", ")} but BRIEFING.md did not.\n` +
      `Update ${stale.map((p) => `${p}/BRIEFING.md`).join(", ")}, or add a line "Briefing: no change" to the pull request description and re-run this job.`,
  );
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
