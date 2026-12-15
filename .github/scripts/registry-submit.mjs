#!/usr/bin/env node
// Submits each plugin's latest release to the Paseo registry (getpaseo/plugins).
//
// The registry bumps npm plugins on its own, but never a Git plugin: every release has to be
// submitted again through its "Submit a plugin" issue form, with the folder URL pinned to the new
// tag. Its intake bot then opens a review pull request, and the listing on paseo.sh/plugins moves
// once that merges. Compass 0.1.1 and 0.1.2 were released without one, so the listing stayed on
// 0.1.0 until someone noticed.
//
// For each plugin (every one in release-please-config.json unless named), this:
// 1. Finds its highest `<plugin>-vX.Y.Z` tag on the public remote and the commit it names.
// 2. Reads the plugin's registry record. A plugin with no record was never listed: its first
//    submission is a decision for the owner, so it is reported and skipped.
// 3. Submits only a release newer than the pin, so it never asks the registry to go back. A pin
//    on one of the plugin's release tags compares by version; any other pin (the registry also
//    accepts a commit from main) compares by history. It also stops when a submission issue for
//    the exact source URL already exists, open or closed, so a rerun never files a duplicate.
// 4. Checks the release before submitting it: a published GitHub release exists for the tag, the
//    tagged commit is on main, and the plugin's package.json at the tag carries the tag's version.
// 5. Prints the issue it would open. With --submit, opens it with `gh issue create` under the
//    signed-in GitHub account. The body copies the form's own Markdown, which is what intake parses,
//    and ticks the categories the record already has, so the listing keeps its categories.
//
// Usage: node .github/scripts/registry-submit.mjs [plugin ...] [--submit]

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER = "spacedock-dev";
export const REPO = "paseo-plugins";
export const REMOTE = `https://github.com/${OWNER}/${REPO}.git`;
export const REGISTRY = "getpaseo/plugins";

/** Parses `X.Y.Z` into numbers, or returns null. Prerelease tags are never submitted. */
export function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? match.slice(1).map(Number) : null;
}

/**
 * The highest release tag for `plugin` among `git ls-remote --tags` lines, with the commit it
 * names. An annotated tag's peeled `^{}` line wins over the tag object's own line.
 */
export function latestTag(lsRemote, plugin) {
  const prefix = `refs/tags/${plugin}-v`;
  const tags = new Map();
  for (const line of lsRemote.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith(prefix)) continue;
    const peeled = ref.endsWith("^{}");
    const tag = ref.slice("refs/tags/".length, peeled ? -3 : undefined);
    const version = parseVersion(tag.slice(plugin.length + 2));
    if (!version) continue;
    const known = tags.get(tag);
    if (!known || peeled) tags.set(tag, { tag, version, commit: sha });
  }
  const sorted = [...tags.values()].sort((a, b) => {
    for (let i = 0; i < 3; i += 1) if (a.version[i] !== b.version[i]) return b.version[i] - a.version[i];
    return 0;
  });
  return sorted[0] ? { tag: sorted[0].tag, version: sorted[0].version.join("."), commit: sorted[0].commit } : null;
}

/** The folder URL the registry pins, for one plugin at one tag. */
export function sourceUrl(plugin, tag) {
  return `https://github.com/${OWNER}/${REPO}/tree/${tag}/${plugin}`;
}

/** True when the registry record already pins this tag or commit. */
export function isCurrent(record, release) {
  return record?.artifact?.tag === release.tag || record?.artifact?.commit === release.commit;
}

/** -1, 0 or 1 as version `a` is lower than, equal to or higher than `b`. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * Whether `release` is newer than what the registry pins, and why. Only a newer release is ever
 * submitted: the registry also accepts a commit from `main` or any other reference, so its pin can
 * be ahead of the latest tag here, and submitting the tag would ask it to go back.
 * - A pin on one of this plugin's own release tags compares by version.
 * - Any other pin compares by history: the release must descend from the pinned commit.
 *   `isAncestor(a, b)` answers whether commit a is an ancestor of (or equal to) commit b.
 */
export function newerThanPin(record, release, plugin, isAncestor) {
  const pinnedTag = record?.artifact?.tag;
  const pinnedCommit = record?.artifact?.commit;
  if (isCurrent(record, release)) return { newer: false, reason: `the registry already pins ${release.tag}` };
  const prefix = `${plugin}-v`;
  const pinnedVersion = pinnedTag?.startsWith(prefix) ? parseVersion(pinnedTag.slice(prefix.length)) : null;
  if (pinnedVersion) {
    const order = compareVersions(release.version.split(".").map(Number), pinnedVersion);
    return order > 0
      ? { newer: true, reason: `${release.tag} is newer than the pinned ${pinnedTag}` }
      : { newer: false, reason: `the registry pins ${pinnedTag}, which is not older than ${release.tag}` };
  }
  if (!pinnedCommit) return { newer: false, reason: "the registry record names no commit to compare with" };
  if (isAncestor(release.commit, pinnedCommit)) {
    return { newer: false, reason: `the pinned commit ${pinnedCommit.slice(0, 12)} already contains ${release.tag}` };
  }
  if (!isAncestor(pinnedCommit, release.commit)) {
    return { newer: false, reason: `the pinned commit ${pinnedCommit.slice(0, 12)} is not in ${release.tag}'s history` };
  }
  return { newer: true, reason: `${release.tag} descends from the pinned commit ${pinnedCommit.slice(0, 12)}` };
}

/**
 * The issue body the "Submit a plugin" form would produce: a Source section, then every category
 * in the form's order with the record's own ones ticked. The form calls the first tick the main
 * category, so a record whose main category sorts after another of its categories cannot be kept
 * as it is, and this throws rather than quietly change the listing's main category.
 */
export function submissionBody(source, recordSlugs, categories) {
  const known = new Set(categories.map((category) => category.slug));
  const unknown = recordSlugs.filter((slug) => !known.has(slug));
  if (unknown.length) throw new Error(`The registry no longer offers categories: ${unknown.join(", ")}`);
  const ticked = categories.filter((category) => recordSlugs.includes(category.slug));
  if (ticked[0] && recordSlugs[0] !== ticked[0].slug) {
    throw new Error(
      `The record's main category is ${recordSlugs[0]}, but the form would make it ${ticked[0].slug}. Submit this one by hand.`,
    );
  }
  const boxes = categories.map((category) => `- [${recordSlugs.includes(category.slug) ? "x" : " "}] ${category.label}`);
  return `### Source\n\n${source}\n\n### Categories\n\n${boxes.join("\n")}\n`;
}

/** Issues from `gh issue list --json number,state,url,body` whose body names this exact source. */
export function existingSubmissions(issues, source) {
  return issues.filter((issue) => issue.body.split(/\s+/).includes(source));
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}

function ghJson(args) {
  return JSON.parse(run("gh", args));
}

/** The registry record for a plugin, or null when it has none. */
function readRecord(plugin) {
  try {
    const encoded = run("gh", ["api", `repos/${REGISTRY}/contents/plugins/${OWNER}/${plugin}.json`, "--jq", ".content"]);
    return JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch (error) {
    if (/HTTP 404/.test(String(error.stderr))) return null;
    throw error;
  }
}

/** Reasons the release is not ready to submit, empty when it is. */
function releaseProblems(root, plugin, release) {
  const problems = [];
  const view = (() => {
    try {
      return ghJson(["release", "view", release.tag, "-R", `${OWNER}/${REPO}`, "--json", "isDraft,isPrerelease"]);
    } catch {
      return null;
    }
  })();
  if (!view) problems.push(`no GitHub release for ${release.tag}`);
  else if (view.isDraft || view.isPrerelease) problems.push(`the ${release.tag} release is a draft or prerelease`);
  run("git", ["fetch", "--quiet", REMOTE, "main", `refs/tags/${release.tag}:refs/tags/${release.tag}`], { cwd: root });
  try {
    run("git", ["merge-base", "--is-ancestor", release.commit, "FETCH_HEAD"], { cwd: root });
  } catch {
    problems.push(`${release.tag} is not on main`);
  }
  const manifest = JSON.parse(run("git", ["show", `${release.commit}:${plugin}/package.json`], { cwd: root }));
  if (manifest.version !== release.version) {
    problems.push(`${plugin}/package.json at ${release.tag} says ${manifest.version}`);
  }
  return problems;
}

function displayName(root, plugin) {
  try {
    return JSON.parse(readFileSync(join(root, plugin, "paseo-plugin.json"), "utf8")).name || plugin;
  } catch {
    return plugin;
  }
}

function main(argv) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const submit = argv.includes("--submit");
  const named = argv.filter((arg) => !arg.startsWith("--"));
  const configured = Object.keys(JSON.parse(readFileSync(join(root, "release-please-config.json"), "utf8")).packages);
  const unknown = named.filter((plugin) => !configured.includes(plugin));
  if (unknown.length) {
    console.error(`Not a released plugin: ${unknown.join(", ")}. Choose from: ${configured.join(", ")}`);
    return 2;
  }
  const plugins = named.length ? named : configured;
  const lsRemote = run("git", ["ls-remote", "--tags", REMOTE]);
  const categoryList = JSON.parse(
    Buffer.from(run("gh", ["api", `repos/${REGISTRY}/contents/categories.json`, "--jq", ".content"]), "base64").toString("utf8"),
  );
  let failed = false;
  for (const plugin of plugins) {
    const release = latestTag(lsRemote, plugin);
    if (!release) {
      console.log(`${plugin}: no release tag yet, nothing to submit.`);
      continue;
    }
    const record = readRecord(plugin);
    if (!record) {
      console.log(`${plugin}: not listed on the registry. The first listing is the owner's call; nothing submitted.`);
      continue;
    }
    let verdict;
    try {
      verdict = newerThanPin(record, release, plugin, (ancestor, descendant) => {
        // Both commits come from the public remote, so a fresh checkout can still answer.
        run("git", ["fetch", "--quiet", REMOTE, ancestor, descendant], { cwd: root });
        try {
          run("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd: root });
          return true;
        } catch (error) {
          if (error.status === 1) return false;
          throw error;
        }
      });
    } catch (error) {
      console.error(`${plugin}: could not compare ${release.tag} with the registry's pin: ${String(error.stderr || error.message).trim()}`);
      failed = true;
      continue;
    }
    if (!verdict.newer) {
      console.log(`${plugin}: nothing to submit, ${verdict.reason}.`);
      continue;
    }
    const source = sourceUrl(plugin, release.tag);
    const issues = ghJson([
      "issue", "list", "-R", REGISTRY, "--state", "all", "--limit", "50",
      "--search", `"${release.tag}" in:body`, "--json", "number,state,url,body",
    ]);
    const existing = existingSubmissions(issues, source);
    if (existing.length) {
      const list = existing.map((issue) => `${issue.url} (${issue.state.toLowerCase()})`).join(", ");
      console.log(`${plugin}: ${release.tag} was already submitted: ${list}. The registry pins ${record.artifact?.tag ?? "an untagged commit"} until its review merges.`);
      continue;
    }
    const problems = releaseProblems(root, plugin, release);
    if (problems.length) {
      console.error(`${plugin}: not submitting ${release.tag}: ${problems.join("; ")}.`);
      failed = true;
      continue;
    }
    const title = `${displayName(root, plugin)} ${release.version}`;
    let body;
    try {
      body = submissionBody(source, record.categories ?? [], categoryList);
    } catch (error) {
      console.error(`${plugin}: ${error.message}`);
      failed = true;
      continue;
    }
    console.log(`${plugin}: the registry pins ${record.artifact?.tag ?? record.artifact?.commit}, the latest release is ${release.tag} (${release.commit.slice(0, 12)}).`);
    if (!submit) {
      console.log(`Would open an issue on ${REGISTRY} titled "${title}":\n\n${body}\nRerun with --submit to open it.`);
      continue;
    }
    const url = run("gh", ["issue", "create", "-R", REGISTRY, "--title", title, "--body", body]).trim();
    console.log(`${plugin}: submitted ${release.tag}: ${url}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
