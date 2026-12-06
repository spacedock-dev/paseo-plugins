#!/usr/bin/env node
// Installs one plugin folder into a throwaway Paseo daemon and checks that it loads.
//
// 1. Reads the minimum Paseo version from `requirements.paseo` in the folder's paseo-plugin.json
//    (it must be ">=X.Y.Z") and installs that version of @getpaseo/cli into a temporary folder.
// 2. Copies the folder's tracked files, and nothing else (no node_modules), to a temporary folder:
//    what a Git install gets.
// 3. Starts a daemon in a temporary home on a free loopback port, with plugins on and the relay
//    off, installs the copy there and passes only when `paseo plugin ls` shows the plugin
//    `running` with no error. On failure it prints `paseo plugin logs <id>` and the daemon log.
// 4. Stops the daemon and deletes the temporary folders. It never reads or writes ~/.paseo: every
//    command gets an explicit --home, and PASEO_* variables are removed from its environment.
//
// Usage: node install-plugin.mjs <plugin-folder>
// Exits 0 when the plugin runs, 1 otherwise.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

// Copies the files git tracks under `pluginDir` (as they are in the working tree) into `dest`.
function copyTracked(pluginDir, dest) {
  const files = execFileSync("git", ["ls-files", "-z", "--", "."], { cwd: pluginDir, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  if (files.length === 0) throw new Error(`git tracks no files in ${pluginDir}`);
  for (const file of files) {
    mkdirSync(dirname(join(dest, file)), { recursive: true });
    copyFileSync(join(pluginDir, file), join(dest, file));
  }
  return files.length;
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
 */
export async function installCheck(pluginDir) {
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
  let cli;
  let started = false;
  const paseo = (cli, args) => {
    const result = spawnSync(cli, [...args, "--home", home], { env, encoding: "utf8" });
    return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
  };
  try {
    cli = installCli(version, join(work, "cli"));
    say(`Paseo CLI ${execFileSync(cli, ["--version"], { env, encoding: "utf8" }).trim()} (plugin requires ${manifest.requirements.paseo})`);
    say(`Copied ${copyTracked(dir, copy)} tracked files of ${pluginDir}`);

    const port = await freePort();
    for (const [key, value, ...flags] of [
      ["daemon.listen", `127.0.0.1:${port}`, "--string"],
      ["daemon.relay.enabled", "false"],
      ["pluginsEnabled", "true"],
    ]) {
      const set = paseo(cli, ["daemon", "config", "set", key, value, ...flags]);
      if (set.status !== 0) throw new Error(`paseo daemon config set ${key} failed:\n${set.out}`);
    }

    const start = paseo(cli, ["daemon", "start", "--timeout", "180"]);
    say(start.out);
    started = start.status === 0;
    let row;
    if (started) {
      const install = paseo(cli, ["plugin", "install", copy, "--json"]);
      say(`$ paseo plugin install <copy of ${pluginDir}> (exit ${install.status})\n${install.out}`);
      const ls = paseo(cli, ["plugin", "ls", "--json"]);
      const rows = ls.status === 0 ? JSON.parse(ls.out) : [];
      row = rows.find((entry) => entry.id === id);
      say(`$ paseo plugin ls\n${paseo(cli, ["plugin", "ls"]).out}`);
    }
    const ok = isRunning(row);
    if (ok) {
      say(`PASS: ${id} is running`);
    } else {
      say(`FAIL: ${id} is ${row ? `${row.status}${row.error ? `: ${row.error}` : ""}` : "not listed"}`);
      if (started) say(`$ paseo plugin logs ${id}\n${paseo(cli, ["plugin", "logs", id]).out}`);
      const log = join(home, "daemon.log");
      if (existsSync(log)) say(`--- daemon log (last 300 lines) ---\n${readFileSync(log, "utf8").split("\n").slice(-300).join("\n")}`);
    }
    return { ok, row, output: lines.join("\n") };
  } finally {
    // Stop the daemon even when `daemon start` failed, in case it half-started.
    if (cli) console.log(paseo(cli, ["daemon", "stop"]).out);
    rmSync(work, { recursive: true, force: true });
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
