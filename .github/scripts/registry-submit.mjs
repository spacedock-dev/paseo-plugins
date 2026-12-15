#!/usr/bin/env node
// Submits a plugin's latest release to the Paseo registry (getpaseo/plugins).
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
//    submission is a decision for the owner, so it is reported and skipped. A record that is not
//    a Git pin of this repository's folder of the same name is refused.
// 3. Submits only a release newer than the pin, so it never asks the registry to go back. A pin
//    on one of the plugin's release tags compares by version, and its commit must also be in the
//    release's history; any other pin (the registry also accepts a commit from main) compares by
//    history alone.
// 4. Refuses when the registry already has a submission for this release, in any spelling intake
//    accepts and in any state, or any open submission or pull request for this plugin: a second
//    review open beside the first could merge out of order and move the pin back.
// 5. Checks the release: a published GitHub release exists for the tag, the tagged commit is on
//    main, and the plugin's package.json at the tag carries the tag's version.
// 6. Prints the issue it would open. `--submit <tag> ...` opens it with `gh issue create` under
//    the signed-in GitHub account, for exactly the tags named, and refuses if a tag is no longer
//    the one this run would submit. The body copies the form's own Markdown, which is what intake
//    parses, and ticks the categories the record already has; the title is the plugin's name alone,
//    because intake saves the issue title as the listing's name.
//
// It posts nothing without --submit. It does fetch Git objects from the public remote into the
// local repository, without creating or moving any ref.
//
// Usage: node .github/scripts/registry-submit.mjs [plugin ...]
//        node .github/scripts/registry-submit.mjs --submit <plugin>-vX.Y.Z [...]

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER = "spacedock-dev";
export const REPO = "paseo-plugins";
export const REMOTE = `https://github.com/${OWNER}/${REPO}.git`;
export const REGISTRY = "getpaseo/plugins";

/** Parses `X.Y.Z` with no leading zeros into numbers, or returns null. Prereleases never qualify. */
export function parseVersion(text) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(text);
  return match ? match.slice(1).map(Number) : null;
}

/** -1, 0 or 1 as version `a` is lower than, equal to or higher than `b`. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** Splits `<plugin>-vX.Y.Z` into its plugin and version, or returns null. */
export function parseTag(tag, plugins) {
  for (const plugin of plugins) {
    if (!tag.startsWith(`${plugin}-v`)) continue;
    const version = parseVersion(tag.slice(plugin.length + 2));
    if (version) return { plugin, version: version.join(".") };
  }
  return null;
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
  const sorted = [...tags.values()].sort((a, b) => compareVersions(b.version, a.version));
  return sorted[0] ? { tag: sorted[0].tag, version: sorted[0].version.join("."), commit: sorted[0].commit } : null;
}

/** The folder URL the registry pins, for one plugin at one tag. */
export function sourceUrl(plugin, tag) {
  return `https://github.com/${OWNER}/${REPO}/tree/${tag}/${plugin}`;
}

/** A Git remote URL compared case-insensitively, without `.git` or a trailing slash. */
function normalizeRemote(url) {
  return String(url ?? "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

/** Why the registry record is not a Git pin of this repository's `plugin` folder, or null. */
export function recordMismatch(record, plugin) {
  const artifact = record?.artifact ?? {};
  if (artifact.kind !== "git") return `the registry record is a ${artifact.kind ?? "unknown"} artifact, not a Git pin`;
  if (normalizeRemote(artifact.remote) !== normalizeRemote(REMOTE)) {
    return `the registry record pins ${artifact.remote}, not ${REMOTE}`;
  }
  if ((artifact.pluginPath ?? "").replace(/^\/+|\/+$/g, "") !== plugin) {
    return `the registry record pins the folder ${artifact.pluginPath ?? "(none)"}, not ${plugin}`;
  }
  return null;
}

/** True when the registry record already pins this tag or commit. */
export function isCurrent(record, release) {
  return record?.artifact?.tag === release.tag || record?.artifact?.commit === release.commit;
}

/**
 * Whether `release` is newer than what the registry pins, and why. Only a newer release is ever
 * submitted: the registry also accepts a commit from `main` or any other reference, so its pin can
 * be ahead of the latest tag here, and submitting the tag would ask it to go back.
 * - A pin on one of this plugin's own release tags compares by version, and its commit must also
 *   be in the release's history, so a record whose tag and commit disagree is not trusted.
 * - Any other pin compares by history: the release must descend from the pinned commit.
 *   `isAncestor(a, b)` answers whether commit a is an ancestor of (or equal to) commit b.
 */
export function newerThanPin(record, release, plugin, isAncestor) {
  const pinnedTag = record?.artifact?.tag;
  const pinnedCommit = record?.artifact?.commit;
  if (isCurrent(record, release)) return { newer: false, reason: `the registry already pins ${release.tag}` };
  if (!pinnedCommit) return { newer: false, reason: "the registry record names no commit to compare with" };
  const prefix = `${plugin}-v`;
  const pinnedVersion = pinnedTag?.startsWith(prefix) ? parseVersion(pinnedTag.slice(prefix.length)) : null;
  if (pinnedVersion && compareVersions(release.version.split(".").map(Number), pinnedVersion) <= 0) {
    return { newer: false, reason: `the registry pins ${pinnedTag}, which is not older than ${release.tag}` };
  }
  if (isAncestor(release.commit, pinnedCommit)) {
    return { newer: false, reason: `the pinned commit ${pinnedCommit.slice(0, 12)} already contains ${release.tag}` };
  }
  if (!isAncestor(pinnedCommit, release.commit)) {
    return { newer: false, reason: `the pinned commit ${pinnedCommit.slice(0, 12)} is not in ${release.tag}'s history` };
  }
  return {
    newer: true,
    reason: pinnedVersion
      ? `${release.tag} is newer than the pinned ${pinnedTag}`
      : `${release.tag} descends from the pinned commit ${pinnedCommit.slice(0, 12)}`,
  };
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

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What a submission issue's Source names, read loosely on purpose. Intake accepts many spellings
 * of one source (a trailing slash, angle brackets, a Markdown link, any letter case, `.git`, the
 * `repo:folder#ref` form, a `ref:` line), and a duplicate missed here is a second public review
 * of the same release, while one over-matched only stops the script to ask. So this reads the
 * Source section (the whole body when it has none) as lower-case text:
 * - `plugin`: it names this repository and the plugin's folder, after `/` or `:`.
 * - `release`: it also names the release tag, or a commit that is the release commit or a prefix
 *   of at least seven characters.
 */
export function submissionMatch(body, plugin, release) {
  const section = /^###\s+Source\s*$([\s\S]*?)(?=^###\s|(?![\s\S]))/im.exec(body ?? "")?.[1] ?? body ?? "";
  const text = section.toLowerCase();
  const names = text.includes(`${OWNER}/${REPO}`) && new RegExp(`[/:]${escapeRegExp(plugin)}(?![a-z0-9_.-])`).test(text);
  if (!names) return { plugin: false, release: false };
  const tag = new RegExp(`${escapeRegExp(release.tag.toLowerCase())}(?![0-9]|\\.[0-9])`).test(text);
  const commit = (text.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((hex) => release.commit.toLowerCase().startsWith(hex));
  return { plugin: true, release: tag || commit };
}

/** Parses the command line, or returns `{ error }`. */
export function parseArgs(argv) {
  const flags = argv.filter((arg) => arg.startsWith("-"));
  const unknown = flags.filter((flag) => flag !== "--submit");
  if (unknown.length) return { error: `Unknown option ${unknown.join(", ")}. The only option is --submit <tag> ...` };
  const words = argv.filter((arg) => !arg.startsWith("-"));
  if (!flags.length) return { submit: false, plugins: words };
  if (!words.length) {
    return { error: "--submit needs the release tags you approved, such as --submit compass-v0.1.2" };
  }
  return { submit: true, tags: words };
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

/**
 * Every registry issue that could be a submission from this repository. Search finds anyone's,
 * by the repository name in the body; the REST list of the signed-in account's own issues does not
 * go through the search index, so an issue this account opened a moment ago is never missed.
 */
function registryIssues(login) {
  const searched = ghJson([
    "issue", "list", "-R", REGISTRY, "--state", "all", "--limit", "200",
    "--search", `"${OWNER}/${REPO}" in:body`, "--json", "number,state,url,body",
  ]);
  const own = ghJson([
    "api", `repos/${REGISTRY}/issues?creator=${login}&state=all&per_page=100`,
    "--jq", "[.[] | select(.pull_request == null) | {number, state: (.state | ascii_upcase), url: .html_url, body}]",
  ]);
  const byNumber = new Map();
  for (const issue of [...searched, ...own]) byNumber.set(issue.number, issue);
  return [...byNumber.values()];
}

/** Open registry pull requests that change this plugin's record. */
function openRecordPulls(plugin) {
  const path = `plugins/${OWNER}/${plugin}.json`;
  return ghJson(["pr", "list", "-R", REGISTRY, "--state", "open", "--limit", "500", "--json", "url,files"]).filter((pull) =>
    (pull.files ?? []).some((file) => file.path === path),
  );
}

function isAncestorIn(root) {
  return (ancestor, descendant) => {
    // Both commits come from the public remote, so a fresh checkout can still answer. Fetching by
    // object id writes no ref.
    run("git", ["fetch", "--quiet", "--no-tags", REMOTE, ancestor, descendant], { cwd: root });
    try {
      run("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd: root });
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  };
}

/** Reasons the release is not ready to submit, empty when it is. */
function releaseProblems(root, plugin, release, mainCommit, isAncestor) {
  const problems = [];
  let view = null;
  try {
    view = ghJson(["release", "view", release.tag, "-R", `${OWNER}/${REPO}`, "--json", "isDraft,isPrerelease"]);
  } catch {
    // A missing release and an unreadable one both refuse.
  }
  if (!view) problems.push(`no published GitHub release could be read for ${release.tag}`);
  else if (view.isDraft || view.isPrerelease) problems.push(`the ${release.tag} release is a draft or prerelease`);
  if (!isAncestor(release.commit, mainCommit)) problems.push(`${release.tag} is not on main`);
  let manifest = null;
  try {
    manifest = JSON.parse(run("git", ["show", `${release.commit}:${plugin}/package.json`], { cwd: root }));
  } catch {
    problems.push(`${plugin}/package.json could not be read at ${release.tag}`);
  }
  if (manifest && manifest.version !== release.version) {
    problems.push(`${plugin}/package.json at ${release.tag} says ${manifest.version}`);
  }
  return problems;
}

/** The plugin's name from its manifest at the release, which is what intake should keep as the listing name. */
function displayName(root, plugin, commit) {
  try {
    return JSON.parse(run("git", ["show", `${commit}:${plugin}/paseo-plugin.json`], { cwd: root })).name || plugin;
  } catch {
    return plugin;
  }
}

/** Checks one plugin. Returns `{ status, ... }`; only status "ready" carries a title and body. */
function assess(context, plugin) {
  const { root, lsRemote, mainCommit, categoryList, issues, isAncestor } = context;
  const release = latestTag(lsRemote, plugin);
  if (!release) return { status: "skip", message: "no release tag yet, nothing to submit." };
  const record = readRecord(plugin);
  if (!record) {
    return { status: "skip", release, message: "not listed on the registry. The first listing is the owner's call; nothing submitted." };
  }
  const mismatch = recordMismatch(record, plugin);
  if (mismatch) return { status: "refuse", release, message: `${mismatch}. Check the record before submitting by hand.` };
  const verdict = newerThanPin(record, release, plugin, isAncestor);
  if (!verdict.newer) return { status: "skip", release, message: `nothing to submit, ${verdict.reason}.` };

  const matches = issues.map((issue) => ({ issue, match: submissionMatch(issue.body, plugin, release) }));
  const same = matches.filter(({ match }) => match.release).map(({ issue }) => issue);
  if (same.length) {
    const list = same.map((issue) => `${issue.url} (${issue.state.toLowerCase()})`).join(", ");
    const open = same.some((issue) => issue.state === "OPEN");
    return {
      status: "skip",
      release,
      message: open
        ? `${release.tag} is already submitted and in review: ${list}.`
        : `${release.tag} was already submitted, and the issue was closed without the registry pinning it: ${list}. Read why before submitting it again by hand.`,
    };
  }
  const otherOpen = matches.filter(({ match, issue }) => match.plugin && issue.state === "OPEN").map(({ issue }) => issue.url);
  const pulls = openRecordPulls(plugin).map((pull) => pull.url);
  if (otherOpen.length || pulls.length) {
    return {
      status: "refuse",
      release,
      message: `another submission or change for ${plugin} is still open (${[...otherOpen, ...pulls].join(", ")}). Two reviews can merge out of order and move the pin back, so close the superseded one or wait for it, then run this again.`,
    };
  }
  const problems = releaseProblems(root, plugin, release, mainCommit, isAncestor);
  if (problems.length) return { status: "refuse", release, message: `not submitting ${release.tag}: ${problems.join("; ")}.` };
  const body = submissionBody(sourceUrl(plugin, release.tag), record.categories ?? [], categoryList);
  return {
    status: "ready",
    release,
    title: displayName(root, plugin, release.commit),
    body,
    message: `the registry pins ${record.artifact.tag ?? record.artifact.commit}, the latest release is ${release.tag} (${release.commit.slice(0, 12)}).`,
  };
}

function main(argv) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const args = parseArgs(argv);
  if (args.error) {
    console.error(args.error);
    return 2;
  }
  const configured = Object.keys(JSON.parse(readFileSync(join(root, "release-please-config.json"), "utf8")).packages);
  let plugins;
  let approved = new Map();
  if (args.submit) {
    for (const tag of args.tags) {
      const parsed = parseTag(tag, configured);
      if (!parsed) {
        console.error(`Not a release tag of this repository: ${tag}. Tags look like <plugin>-vX.Y.Z, for ${configured.join(", ")}.`);
        return 2;
      }
      if (approved.has(parsed.plugin)) {
        console.error(`Name one tag per plugin: ${approved.get(parsed.plugin)} and ${tag}.`);
        return 2;
      }
      approved.set(parsed.plugin, tag);
    }
    plugins = [...approved.keys()];
  } else {
    const unknown = args.plugins.filter((plugin) => !configured.includes(plugin));
    if (unknown.length) {
      console.error(`Not a released plugin: ${unknown.join(", ")}. Choose from: ${configured.join(", ")}`);
      return 2;
    }
    plugins = args.plugins.length ? args.plugins : configured;
  }

  const context = {
    root,
    lsRemote: run("git", ["ls-remote", "--tags", REMOTE]),
    mainCommit: run("git", ["ls-remote", REMOTE, "refs/heads/main"]).split(/\s+/)[0],
    categoryList: JSON.parse(
      Buffer.from(run("gh", ["api", `repos/${REGISTRY}/contents/categories.json`, "--jq", ".content"]), "base64").toString("utf8"),
    ),
    issues: registryIssues(run("gh", ["api", "user", "--jq", ".login"]).trim()),
    isAncestor: isAncestorIn(root),
  };
  if (!/^[0-9a-f]{40}$/.test(context.mainCommit)) throw new Error(`Could not read main's commit from ${REMOTE}`);

  let failed = false;
  for (const plugin of plugins) {
    try {
      const result = assess(context, plugin);
      if (result.status !== "ready") {
        (result.status === "refuse" ? console.error : console.log)(`${plugin}: ${result.message}`);
        if (result.status === "refuse") failed = true;
        if (args.submit) failed = true;
        continue;
      }
      console.log(`${plugin}: ${result.message}`);
      if (!args.submit) {
        console.log(
          `Would open an issue on ${REGISTRY} titled "${result.title}":\n\n${result.body}\nTo open it: node .github/scripts/registry-submit.mjs --submit ${result.release.tag}`,
        );
        continue;
      }
      if (approved.get(plugin) !== result.release.tag) {
        console.error(`${plugin}: the release to submit is now ${result.release.tag}, not the approved ${approved.get(plugin)}. Run without --submit and approve again.`);
        failed = true;
        continue;
      }
      const url = run("gh", ["issue", "create", "-R", REGISTRY, "--title", result.title, "--body", result.body]).trim();
      console.log(`${plugin}: submitted ${result.release.tag}: ${url}`);
    } catch (error) {
      console.error(`${plugin}: stopped: ${String(error.stderr || error.message).trim()}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.stderr || error.message).trim());
    process.exitCode = 1;
  }
}
