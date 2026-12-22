import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { cloneAtHead, installCheck, isRunning, minimumPaseo } from "./install-plugin.mjs";

test("minimumPaseo reads the version from a >=X.Y.Z requirement", () => {
  assert.equal(minimumPaseo(">=0.19.1"), "0.19.1");
  assert.equal(minimumPaseo(">= 1.2.3 "), "1.2.3");
});

test("minimumPaseo rejects anything but a >=X.Y.Z minimum, saying so", () => {
  for (const requirement of ["^0.19.1", "0.19.1", ">=0.19", ">=0.19.1 <0.20.0", "*", ">0.19.1"]) {
    assert.throws(() => minimumPaseo(requirement), {
      message: `paseo-plugin.json requirements.paseo is "${requirement}"; the install test needs a minimum in the form ">=X.Y.Z"`,
    });
  }
});

test("minimumPaseo rejects a missing requirement, saying so", () => {
  assert.throws(() => minimumPaseo(undefined), /has no requirements\.paseo/);
});

test("isRunning passes only a running row with no error", () => {
  assert.equal(isRunning({ id: "a", status: "running" }), true);
  assert.equal(isRunning({ id: "a", status: "failed", error: "boom" }), false);
  assert.equal(isRunning({ id: "a", status: "running", error: "boom" }), false);
  assert.equal(isRunning({ id: "a", status: "stopped" }), false);
  assert.equal(isRunning(undefined), false);
});

// A throwaway Git repository with one plugin folder, `plugin/`, committed.
function pluginRepo(files) {
  const root = mkdtempSync(join(tmpdir(), "install-plugin-test-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "core.symlinks", "true");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (content.symlink) symlinkSync(content.symlink, join(root, path));
    else writeFileSync(join(root, path), content);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  return { root, plugin: join(root, "plugin"), git };
}

test("cloneAtHead gives what a Git install gets: no untracked, ignored or uncommitted files", () => {
  const { root, plugin } = pluginRepo({
    "plugin/paseo-plugin.json": "{}",
    "plugin/.gitignore": "generated.js\n",
    "plugin/entry.js": { symlink: "generated.js" },
    "plugin/lib/a.js": "committed\n",
  });
  try {
    // After the commit: an ignored generated file the link points at, an untracked file and an
    // uncommitted edit. A Git install gets none of them.
    writeFileSync(join(plugin, "generated.js"), "generated\n");
    writeFileSync(join(plugin, "untracked.js"), "untracked\n");
    writeFileSync(join(plugin, "lib", "a.js"), "edited, not committed\n");

    const copy = cloneAtHead(plugin, join(root, "clone"));
    assert.equal(copy, join(root, "clone", "plugin/"));
    assert.equal(lstatSync(join(copy, "entry.js")).isSymbolicLink(), true);
    assert.equal(existsSync(join(copy, "entry.js")), false, "the link dangles, as in a Git install");
    assert.equal(existsSync(join(copy, "generated.js")), false);
    assert.equal(existsSync(join(copy, "untracked.js")), false);
    assert.equal(readFileSync(join(copy, "lib", "a.js"), "utf8"), "committed\n");
    assert.equal(existsSync(join(copy, "paseo-plugin.json")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cloneAtHead resolves a tracked symlink to a sibling folder", () => {
  const { root, plugin } = pluginRepo({
    "plugin/paseo-plugin.json": "{}",
    "plugin/shared": { symlink: "../shared" },
    "shared/util.js": "shared code\n",
  });
  try {
    const copy = cloneAtHead(plugin, join(root, "clone"));
    assert.equal(readFileSync(join(copy, "shared", "util.js"), "utf8"), "shared code\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A stand-in Paseo CLI: `plugin ls --json` prints `lsJson`, `daemon start` exits `startExit` after
// writing a daemon log, `plugin install` exits `installExit`, `plugin logs` prints a marker.
// `lsStderr`, when given, is a warning `plugin ls --json` also prints on stderr.
function fakeCli(dir, { lsJson, lsStderr = "", startExit = 0, installExit = 0 }) {
  const cli = join(dir, "paseo");
  writeFileSync(
    cli,
    `#!/bin/sh
for last; do :; done
home="$last"
case "$*" in
  --version*) echo 0.0.0-fake ;;
  "daemon start"*) mkdir -p "$home"; echo "DAEMON-LOG-MARKER" > "$home/daemon.log"; exit ${startExit} ;;
  "plugin install"*) exit ${installExit} ;;
  "plugin ls --json"*) printf '%s\\n' '${lsJson}'; [ -n '${lsStderr}' ] && printf '%s\\n' '${lsStderr}' >&2 ;;
  "plugin logs"*) echo "PLUGIN-LOG-MARKER" ;;
esac
exit 0
`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

for (const [name, fake, failure] of [
  ["plugin ls prints something that is not JSON", { lsJson: "Error: not json" }, "did not print JSON"],
  ["plugin ls prints JSON that is not a list", { lsJson: '{"id":"x"}' }, "did not print a list"],
  ["daemon start fails", { lsJson: "[]", startExit: 1 }, "paseo daemon start exited 1"],
  ["the plugin is not listed", { lsJson: "[]" }, "fixture is not listed"],
  [
    "plugin install fails, even if the plugin is then listed running",
    { lsJson: '[{"id":"fixture","status":"running"}]', installExit: 1 },
    "paseo plugin install exited 1",
  ],
]) {
  test(`installCheck prints plugin logs and the daemon log when ${name}`, async () => {
    const { root, plugin } = pluginRepo({
      "plugin/paseo-plugin.json": JSON.stringify({ id: "fixture", requirements: { paseo: ">=0.0.1" } }),
    });
    try {
      const { ok, output } = await installCheck(plugin, { cli: fakeCli(root, fake) });
      assert.equal(ok, false);
      assert.match(output, new RegExp(`FAIL: .*${failure}`));
      assert.match(output, /\$ paseo plugin logs fixture\nPLUGIN-LOG-MARKER/);
      assert.match(output, /--- daemon log \(last 300 lines\) ---\nDAEMON-LOG-MARKER/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("installCheck passes a running row", async () => {
  const { root, plugin } = pluginRepo({
    "plugin/paseo-plugin.json": JSON.stringify({ id: "fixture", requirements: { paseo: ">=0.0.1" } }),
  });
  try {
    const { ok, output } = await installCheck(plugin, {
      cli: fakeCli(root, { lsJson: '[{"id":"fixture","status":"running"}]' }),
    });
    assert.equal(ok, true);
    assert.match(output, /PASS: fixture is running/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, options, expected] of [
  ["the plugin's minimum Paseo", {}, "0.0.1"],
  ["the Paseo version it is given", { version: "latest" }, "latest"],
]) {
  test(`installCheck installs ${name}`, async () => {
    const { root, plugin } = pluginRepo({
      "plugin/paseo-plugin.json": JSON.stringify({ id: "fixture", requirements: { paseo: ">=0.0.1" } }),
    });
    const bin = join(root, "bin");
    mkdirSync(bin);
    const cli = fakeCli(root, { lsJson: '[{"id":"fixture","status":"running"}]' });
    // A stand-in npm: `npm install --prefix <dir> ... <package>` records the package.
    writeFileSync(
      join(bin, "npm"),
      `#!/bin/sh
for last; do :; done
echo "$last" > '${join(root, "installed")}'
mkdir -p "$3/node_modules/.bin"
cp '${cli}' "$3/node_modules/.bin/paseo"
`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const { ok, output } = await installCheck(plugin, options);
      assert.equal(ok, true, output);
      assert.equal(readFileSync(join(root, "installed"), "utf8"), `@getpaseo/cli@${expected}\n`);
    } finally {
      process.env.PATH = path;
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("installCheck parses plugin ls stdout alone, so a warning on stderr does not fail it", async () => {
  const { root, plugin } = pluginRepo({
    "plugin/paseo-plugin.json": JSON.stringify({ id: "fixture", requirements: { paseo: ">=0.0.1" } }),
  });
  try {
    const { ok, output } = await installCheck(plugin, {
      cli: fakeCli(root, {
        lsJson: '[{"id":"fixture","status":"running"}]',
        lsStderr: "Warning: a newer Paseo is available",
      }),
    });
    assert.equal(ok, true, output);
    assert.match(output, /PASS: fixture is running/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installCheck reads the committed paseo-plugin.json, not an uncommitted edit", async () => {
  const { root, plugin } = pluginRepo({
    "plugin/paseo-plugin.json": JSON.stringify({ id: "fixture", requirements: { paseo: ">=0.0.1" } }),
  });
  try {
    // An earlier CI step edits the manifest in the working tree; the install uses the commit.
    writeFileSync(
      join(plugin, "paseo-plugin.json"),
      JSON.stringify({ id: "edited", requirements: { paseo: ">=9.9.9" } }),
    );
    const { ok, output } = await installCheck(plugin, {
      cli: fakeCli(root, { lsJson: '[{"id":"fixture","status":"running"}]' }),
    });
    assert.equal(ok, true, output);
    assert.match(output, /\(plugin requires >=0\.0\.1\)/);
    assert.match(output, /PASS: fixture is running/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
