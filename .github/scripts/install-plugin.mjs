#!/usr/bin/env node
// Installs one plugin folder into a throwaway Paseo daemon and checks that it loads.
//
// 1. Clones the repository at HEAD (`git clone --no-local`, then checks out the HEAD commit) into a
//    temporary folder, as a Git install gets it: untracked, ignored and uncommitted files are not in
//    it. This works from a shallow checkout such as actions/checkout's default.
// 2. Reads the minimum Paseo version from `requirements.paseo` in the clone's paseo-plugin.json
//    (it must be ">=X.Y.Z"), so an uncommitted edit cannot change it, and installs that version of
//    @getpaseo/cli, or the one named on the command line, into a temporary folder.
// 3. Starts a daemon in a temporary home on a free loopback port, with plugins on and the relay
//    off, installs the plugin folder of the clone there and passes only when `paseo plugin ls` shows the plugin
//    `running` with no error. On any failure after setup it prints `paseo plugin logs <id>` and the
//    daemon log before anything is deleted.
// 4. Stops the daemon and deletes the temporary folders. It never reads or writes ~/.paseo: every
//    command gets an explicit --home, and PASEO_* variables are removed from its environment.
//
// Usage: node install-plugin.mjs <plugin-folder> [paseo-version]
// Exits 0 when the plugin runs, 1 otherwise.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
 * Clones the repository that holds `pluginDir` into `dest` and checks out its HEAD commit, so
 * nothing untracked, ignored or uncommitted is in it. Returns the plugin folder inside the clone.
 */
export function cloneAtHead(pluginDir, dest) {
  const inPlugin = (args) => execFileSync("git", args, { cwd: pluginDir, encoding: "utf8" }).trim();
  const top = inPlugin(["rev-parse", "--show-toplevel"]);
  const head = inPlugin(["rev-parse", "HEAD"]);
  const prefix = inPlugin(["rev-parse", "--show-prefix"]);
  execFileSync("git", ["clone", "--quiet", "--no-local", "--no-checkout", top, dest]);
  execFileSync("git", ["-C", dest, "checkout", "--quiet", "--detach", head]);
  const plugin = join(dest, prefix);
  if (!existsSync(join(plugin, "paseo-plugin.json"))) {
    throw new Error(`${pluginDir}/paseo-plugin.json is not committed at HEAD`);
  }
  return plugin;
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
 * `options.version` tests against that @getpaseo/cli version or tag instead of the plugin's minimum.
 * `options.cli` uses that Paseo CLI instead of installing one (the tests pass a stand-in).
 */
export async function installCheck(pluginDir, options = {}) {
  const lines = [];
  const say = (text) => {
    lines.push(text);
    console.log(text);
  };
  const dir = resolve(pluginDir);
  const work = mkdtempSync(join(tmpdir(), "paseo-install-test-"));
  const home = join(work, "home");
  // The manifest comes from the clone, so it is the committed one the install uses.
  let copy;
  let manifest;
  let version;
  let id;
  try {
    copy = cloneAtHead(dir, join(work, "repo"));
    manifest = readManifest(copy);
    const minimum = minimumPaseo(manifest.requirements?.paseo);
    version = options.version ?? minimum;
    id = manifest.id;
    if (typeof id !== "string" || id === "") throw new Error(`${dir}/paseo-plugin.json has no id`);
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
  const env = cleanEnv();
  let cli = options.cli;
  let started = false;
  let row;
  let failure;
  const paseo = (args) => {
    const result = spawnSync(cli, [...args, "--home", home], { env, encoding: "utf8" });
    const spawnError = result.error ? `${result.error.message}\n` : "";
    const stdout = result.stdout ?? "";
    const stderr = `${spawnError}${result.stderr ?? ""}`;
    // `out` (stdout and stderr) is for printing; parse `stdout` alone, as a warning goes to stderr.
    return { status: result.status, stdout, stderr, out: `${stdout}${stderr}`.trim() };
  };
  try {
    cli ??= installCli(version, join(work, "cli"));
    say(`Paseo CLI ${execFileSync(cli, ["--version"], { env, encoding: "utf8" }).trim()} (plugin requires ${manifest.requirements.paseo})`);
    say(`Cloned the repository at HEAD; installing ${copy}`);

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
    say(`$ paseo plugin install <clone of ${pluginDir}> (exit ${install.status})\n${install.out}`);
    if (install.status !== 0) throw new Error(`paseo plugin install exited ${install.status}`);
    const ls = paseo(["plugin", "ls", "--json"]);
    if (ls.status !== 0) throw new Error(`paseo plugin ls --json exited ${ls.status}:\n${ls.out}`);
    let rows;
    try {
      rows = JSON.parse(ls.stdout);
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
  const [pluginDir, version] = process.argv.slice(2);
  if (!pluginDir) {
    console.error("Usage: node install-plugin.mjs <plugin-folder> [paseo-version]");
    process.exit(2);
  }
  try {
    const { ok } = await installCheck(pluginDir, { version });
    process.exit(ok ? 0 : 1);
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
