#!/usr/bin/env node
// Installs one plugin folder into a throwaway Paseo daemon and checks that it loads.
//
// 1. Reads the minimum Paseo version from `requirements.paseo` in the folder's paseo-plugin.json
//    (it must be ">=X.Y.Z") and installs that version of @getpaseo/cli into a temporary folder.
// 2. Writes the folder as committed at HEAD (`git archive`) to a temporary folder: what a Git install
//    gets. Tracked symlinks stay symlinks; untracked, ignored and uncommitted files are left out.
// 3. Starts a daemon in a temporary home on a free loopback port, with plugins on and the relay
//    off, installs the copy there and passes only when `paseo plugin ls` shows the plugin
//    `running` with no error. On any failure after setup it prints `paseo plugin logs <id>` and the
//    daemon log before anything is deleted.
// 4. Stops the daemon and deletes the temporary folders. It never reads or writes ~/.paseo: every
//    command gets an explicit --home, and PASEO_* variables are removed from its environment.
//
// Usage: node install-plugin.mjs <plugin-folder>
// Exits 0 when the plugin runs, 1 otherwise.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The Paseo version to test against, from a paseo-plugin.json `requirements.paseo` value.
 * Only a minimum, ">=X.Y.Z", is accepted; anything else throws with a message saying so.
 */
export function minimumPaseo(requirement) {
  if (typeof requirement !== "string") {
    throw new Error(
      'paseo-plugin.json has no requirements.paseo; the install test needs a minimum such as ">=0.19.1"',
    );
  }
  const match = /^>=\s*(\d+\.\d+\.\d+)$/.exec(requirement.trim());
  if (!match) {
    throw new Error(
      `paseo-plugin.json requirements.paseo is "${requirement}"; the install test needs a minimum in the form ">=X.Y.Z"`,
    );
  }
  return match[1];
}

/** Whether a `paseo plugin ls --json` row shows a plugin that loaded. */
export function isRunning(row) {
  return Boolean(row) && row.status === "running" && !row.error;
}

function readManifest(pluginDir) {
  const path = join(pluginDir, "paseo-plugin.json");
  if (!existsSync(path)) throw new Error(`${path} not found`);
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * Writes into `dest` the plugin folder as a Git install gets it: the folder's tree at HEAD, from
 * `git archive`, so a tracked symlink stays a symlink (dangling when its target is not in the folder's
 * tree) and nothing untracked, ignored or uncommitted is included. Returns the number of entries
 * (files and symlinks) written.
 */
export function copyTracked(pluginDir, dest) {
  const inPlugin = (args) => execFileSync("git", args, { cwd: pluginDir, encoding: "utf8" }).trim();
  const top = inPlugin(["rev-parse", "--show-toplevel"]);
  // Run from the top: in a subfolder, ls-tree and archive would filter a tree path by that subfolder.
  const git = (args) => execFileSync("git", args, { cwd: top, encoding: "utf8" });
  const tree = `HEAD:${inPlugin(["rev-parse", "--show-prefix"])}`;
  const entries = git(["ls-tree", "-r", "-z", "--name-only", tree]).split("\0").filter(Boolean).length;
  if (entries === 0) throw new Error(`git tracks no files in ${pluginDir} at HEAD`);
  mkdirSync(dest, { recursive: true });
  const archive = join(dest, "..", `${basename(dest)}.tar`);
  git(["archive", "--format=tar", `--output=${archive}`, tree]);
  try {
    execFileSync("tar", ["-x", "-f", archive, "-C", dest]);
  } finally {
    rmSync(archive, { force: true });
  }
  return entries;
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

// The environment without PASEO_* variables, so nothing points the CLI at another daemon home.
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_")));
}

function installCli(version, prefix) {
  console.log(`Installing @getpaseo/cli@${version}`);
  execFileSync(
    "npm",
    ["install", "--prefix", prefix, "--no-save", "--no-audit", "--no-fund", `@getpaseo/cli@${version}`],
    { stdio: "inherit" },
  );
  return join(prefix, "node_modules", ".bin", "paseo");
}

/**
 * Installs `pluginDir` into a throwaway daemon. Returns { ok, row, output }: `row` is the plugin's
 * `paseo plugin ls --json` row (or undefined), `output` everything printed, which a caller can search.
 * `options.cli` uses that Paseo CLI instead of installing one (the tests pass a stand-in).
 */
export async function installCheck(pluginDir, options = {}) {
  const lines = [];
  const say = (text) => {
    lines.push(text);
    console.log(text);
  };
  const dir = resolve(pluginDir);
  const manifest = readManifest(dir);
  const version = minimumPaseo(manifest.requirements?.paseo);
  const id = manifest.id;
  if (typeof id !== "string" || id === "") throw new Error(`${dir}/paseo-plugin.json has no id`);

  const work = mkdtempSync(join(tmpdir(), "paseo-install-test-"));
  const home = join(work, "home");
  const copy = join(work, "plugin");
  const env = cleanEnv();
  let cli = options.cli;
  let started = false;
  let row;
  let failure;
  const paseo = (args) => {
    const result = spawnSync(cli, [...args, "--home", home], { env, encoding: "utf8" });
    const spawnError = result.error ? `${result.error.message}\n` : "";
    return { status: result.status, out: `${spawnError}${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
  };
  try {
    cli ??= installCli(version, join(work, "cli"));
    say(`Paseo CLI ${execFileSync(cli, ["--version"], { env, encoding: "utf8" }).trim()} (plugin requires ${manifest.requirements.paseo})`);
    say(`Copied ${copyTracked(dir, copy)} files of ${pluginDir} as committed at HEAD`);

    const port = await freePort();
    for (const [key, value, ...flags] of [
      ["daemon.listen", `127.0.0.1:${port}`, "--string"],
      ["daemon.relay.enabled", "false"],
      ["pluginsEnabled", "true"],
    ]) {
      const set = paseo(["daemon", "config", "set", key, value, ...flags]);
      if (set.status !== 0) throw new Error(`paseo daemon config set ${key} failed:\n${set.out}`);
    }

    const start = paseo(["daemon", "start", "--timeout", "180"]);
    say(start.out);
    started = start.status === 0;
    if (!started) throw new Error(`paseo daemon start exited ${start.status}`);
    const install = paseo(["plugin", "install", copy, "--json"]);
    say(`$ paseo plugin install <copy of ${pluginDir}> (exit ${install.status})\n${install.out}`);
    const ls = paseo(["plugin", "ls", "--json"]);
    if (ls.status !== 0) throw new Error(`paseo plugin ls --json exited ${ls.status}:\n${ls.out}`);
    let rows;
    try {
      rows = JSON.parse(ls.out);
    } catch (error) {
      throw new Error(`paseo plugin ls --json did not print JSON (${error.message}):\n${ls.out}`);
    }
    if (!Array.isArray(rows)) throw new Error(`paseo plugin ls --json did not print a list:\n${ls.out}`);
    row = rows.find((entry) => entry?.id === id);
    say(`$ paseo plugin ls\n${paseo(["plugin", "ls"]).out}`);
  } catch (error) {
    failure = error.message;
  }

  const ok = !failure && isRunning(row);
  try {
    if (ok) {
      say(`PASS: ${id} is running`);
    } else {
      say(`FAIL: ${failure ?? `${id} is ${row ? `${row.status}${row.error ? `: ${row.error}` : ""}` : "not listed"}`}`);
      // Every failure prints both, before the temporary home is deleted.
      say(`$ paseo plugin logs ${id}\n${cli ? paseo(["plugin", "logs", id]).out : "(no Paseo CLI was installed)"}`);
      say(`--- daemon log (last 300 lines) ---\n${daemonLogTail(join(home, "daemon.log"))}`);
    }
    return { ok, row, output: lines.join("\n") };
  } finally {
    // Stop the daemon even when `daemon start` failed, in case it half-started.
    if (cli) console.log(paseo(["daemon", "stop"]).out);
    rmSync(work, { recursive: true, force: true });
  }
}

function daemonLogTail(log) {
  try {
    return readFileSync(log, "utf8").split("\n").slice(-300).join("\n");
  } catch (error) {
    return `(cannot read ${log}: ${error.message})`;
  }
}

async function main() {
  const pluginDir = process.argv[2];
  if (!pluginDir) {
    console.error("Usage: node install-plugin.mjs <plugin-folder>");
    process.exit(2);
  }
  try {
    const { ok } = await installCheck(pluginDir);
    process.exit(ok ? 0 : 1);
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
