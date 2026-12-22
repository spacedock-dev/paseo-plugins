import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { request } from "../../server/request.ts";
import { environment } from "./daemon.mjs";

test("The reader discovers only the demo board and sees its own port and version", async (t) => {
  const { startBoard } = await import("./demo.mjs");
  const home = mkdtempSync(join(tmpdir(), "board-"));
  t.after(() => rmSync(home, { recursive: true }));
  const board = await startBoard(home);
  t.after(() => board.close());
  const { port, address } = board.address();
  assert.equal(address, "127.0.0.1");
  assert.deepEqual(readdirSync(home), [`compass-${port}.json`]);
  const origin = `http://127.0.0.1:${port}`;
  assert.deepEqual((await request(origin + "/api/health")).body, { port, version: "0.0.0-demo" });
  assert.equal((await request(origin + "/api/sessions")).status, 404);
});

test("The reader's browser can reach only the temporary daemon", async () => {
  const { isolate } = await import("./app.mjs");
  const host = "127.0.0.1:45678";
  let http, socket;
  await isolate({
    route: (_, handler) => { http = handler; },
    routeWebSocket: (_, handler) => { socket = handler; },
  }, host);
  for (const target of ["localhost:6767", "127.0.0.1:6767", "localhost:45678", host]) {
    const url = () => `http://${target}/api`;
    assert.equal(await http({ request: () => ({ url }), abort: () => false, continue: () => true,
      fetch: async () => ({ status: () => 200 }), fulfill: () => true }), target === host);
    assert.equal(await socket({ url: () => `ws://${target}/ws`, close: () => false, connectToServer: () => true }), target === host);
  }
});

test("The reader gets six named placeholder images and no images for an unknown state", async () => {
  const { captures } = await import("./shots.mjs");
  assert.deepEqual(captures("placeholder").map(({ file }) => file), [
    "placeholder-dark-desktop.png", "placeholder-dark-narrow.png", "placeholder-dark-phone.png",
    "placeholder-light-desktop.png", "placeholder-light-narrow.png", "placeholder-light-phone.png",
  ]);
  assert.throws(() => captures("other"), /placeholder/);
});

test("The reader lands on a connected host in either supported Paseo layout", async () => {
  const { connected } = await import("./app.mjs");
  for (const path of ["/new?serverId=demo", "/h/demo/new"]) {
    assert.ok(connected(new URL(path, "http://127.0.0.1")));
  }
  for (const path of ["/", "/new", "/new?serverId=", "/h/"]) {
    assert.ok(!connected(new URL(path, "http://127.0.0.1")));
  }
});

test("The reader's own Paseo and Compass settings stay out of the demo", async () => {
  assert.deepEqual(environment("/tmp/demo"), {
    PATH: process.env.PATH, HOME: "/tmp/demo", COMPASS_HOME: "/tmp/demo/.compass",
    PASEO_HOME: "/tmp/demo/.paseo",
  });
});

test("The reader sees only Explorer, including its tabs, at the requested width", async () => {
  const { panelClip } = await import("./app.mjs");
  for (const [size, width, panel] of [["desktop", 1500, 520], ["narrow", 1240, 320], ["phone", 390, 390]]) {
    const shot = { size, width, height: 844 };
    assert.deepEqual(panelClip(shot, panel), { x: width - panel, y: 0, width: panel, height: 844 });
    assert.throws(() => panelClip(shot, 300), /Explorer/);
  }
});

test("The reader gets an error and a clean exit if discovery cannot be published", () => {
  // A leaked listener would keep the child alive after the write fails.
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { startBoard } from "./demo.mjs";
    await startBoard("demo.mjs").catch(error => console.log(error.code));
  `], { cwd: import.meta.dirname, timeout: 2000, encoding: "utf8" });
  assert.match(result.stdout, /ENOTDIR/);
  assert.equal(result.status, 0);
});

test("The reader's browser cannot follow a 302 to another loopback port", async () => {
  const { isolate } = await import("./app.mjs");
  let http;
  await isolate({ routeWebSocket() {}, route(_, handler) { http = handler; } }, "127.0.0.1:45678");
  const redirect = { status: () => 302, headers: () => ({ location: "http://127.0.0.1:45679/" }) };
  const result = await http({
    request: () => ({ url: () => "http://127.0.0.1:45678/bounce" }),
    continue: () => "followed",
    fetch: async (options) => {
      assert.equal(options.maxRedirects, 0);
      return redirect;
    },
    fulfill: () => "followed",
    abort: () => "blocked",
  });
  assert.equal(result, "blocked");
});

// Run the entry point with a stand-in CLI and browser. No installed daemon is reachable.
function fixture(t, mode) {
  // Do not run a broken home derivation against the filesystem.
  assert.equal(environment(tmpdir()).COMPASS_HOME, join(tmpdir(), ".compass"));
  const dir = mkdtempSync(join(tmpdir(), "capture-test-"));
  const root = join(dir, "design/capture");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(root, "shots");
  const tmp = join(root, "tmp");
  const modules = join(root, "node_modules");
  for (const dir of [out, tmp, join(modules, ".bin"), join(modules, "playwright")]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const folder of ["client", "server", "shared", "assets", "test/fixtures"]) mkdirSync(join(dir, folder), { recursive: true });
  for (const file of ["index.client.tsx", "index.server.ts", "paseo-plugin.json", "package.json", "client/data.tsx"]) {
    writeFileSync(join(dir, file), file.endsWith(".json") ? "{}" : "original");
  }
  writeFileSync(join(dir, "design/states.ts"), "export const states = { checking: {} };");
  writeFileSync(join(dir, "design/data.tsx"), "selector");
  writeFileSync(join(dir, "test/fixtures/paseo-session-v1.json"), JSON.stringify([{}, {}, {}, { body: { checks: [{ session: "s", sid: "x" }] } }]));
  copyFileSync(join(import.meta.dirname, "app.mjs"), join(root, "real-app.mjs"));
  for (const name of readdirSync(import.meta.dirname)) {
    if (name.endsWith(".mjs") && name !== "app.mjs" && !name.endsWith(".test.mjs")) copyFileSync(join(import.meta.dirname, name), join(root, name));
  }
  writeFileSync(join(modules, ".bin/paseo"), `#!/bin/sh
echo "$*" >> "$0.log"
test "$HOME" -ef . && test "$PASEO_HOME" = "$HOME/.paseo" && test "$COMPASS_HOME" = "$HOME/.compass" || exit 9
case "$*" in
  *"--home $PASEO_HOME") ;;
  *) exit 9 ;;
esac
case "$*" in
  "workspace create "*) echo '{"workspaceId":"sample"}'; if test "${mode}" = setup; then kill -INT "$PPID"; fi ;;
  "daemon stop "*) if test "${mode}" = render; then exit 1; fi ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(modules, "playwright/index.js"), `
    exports.chromium = { launch: async () => ({ close: async () => console.log("browser closed") }) };
  `);
  writeFileSync(join(root, "app.mjs"), `
    import { writeFileSync } from "node:fs";
    import { panelClip } from "./real-app.mjs";
    import { Server } from "node:net";
    import { setTimeout as delay } from "node:timers/promises";
    const listen = Server.prototype.listen;
    Server.prototype.listen = function (port, host) {
      if (port !== 0 || host !== "127.0.0.1") throw Error("unexpected bind");
      if ("${mode}" === "reserved" && this.constructor === Server) this.address = () => ({ port: 6767 });
      // Detect leaked listeners without hanging the test process.
      process.on("exit", () => { if (this.listening) process.exitCode = 90; });
      return listen.call(this, port, host).unref();
    };
    export async function openApp() {
      let selected;
      const page = {
        getByTestId(id) {
          if (id === "example-picker") return { fill(value) { selected = value; }, blur() {} };
          if (id === "example-" + selected) return { waitFor() {} };
          throw Error("Unexpected selection " + id);
        },
        // The badge capture's consent and row lookups.
        getByRole: () => page, getByLabel: () => page, filter: () => page, first: () => page,
        click() {}, waitFor() {}, waitForTimeout() {}, mouse: { move() {} },
        screenshot: ({ path, clip }) => writeFileSync(path, JSON.stringify({ selected, clip })),
        context: () => ({ close() {} }),
      };
      return page;
    }
    export async function openPanel(page, shot) {
      if ("${mode}" === "render") throw Error("render failure");
      if ("${mode}" === "browser") { process.kill(process.pid, "SIGTERM"); await delay(20); }
      return panelClip(shot, { desktop: shot.desktopWidth ?? 520, narrow: 320, phone: 390 }[shot.size]);
    }
  `);
  const spawn = (...args) => spawnSync(process.execPath, args, {
    cwd: root, env: { PATH: process.env.PATH, TMPDIR: tmp }, encoding: "utf8", timeout: 2500,
  });
  const run = (id = "placeholder") => spawn("shots.mjs", id);
  const runBadge = () => spawn("badge.mjs");
  const log = join(modules, ".bin/paseo.log");
  return { dir, root, out, tmp, run, runBadge, log: () => readFileSync(log, "utf8"), started: () => existsSync(log) };
}

test("The reader can list example filenames without installing Playwright", async t => {
  const { root } = fixture(t, "example");
  renameSync(join(root, "node_modules/playwright"), join(root, "unused"));
  renameSync(join(root, "real-app.mjs"), join(root, "app.mjs"));
  const { captures } = await import(pathToFileURL(join(root, "shots.mjs")));
  assert.equal(captures("checking")[0].file, "checking-dark-desktop.png");
});

for (const mode of ["setup", "browser", "render"]) {
  test(`The reader gets an isolated daemon and cleanup after a ${mode} interruption`, (t) => {
    const { tmp, run, log } = fixture(t, mode);
    const result = run();
    const calls = log();
    assert.match(calls, /daemon config set daemon\.listen 127\.0\.0\.1:(?!6767 )\d+ --string/);
    assert.match(calls, /daemon config set daemon\.relay\.enabled false/);
    assert.match(calls, /workspace create/);
    assert.equal(calls.match(/daemon stop /g)?.length, mode === "render" ? 3 : 1);
    if (mode === "render") assert.match(calls, /daemon stop .*--force/);
    assert.deepEqual(readdirSync(tmp), []);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    if (mode !== "setup") assert.match(result.stdout, /browser closed/);
    if (mode === "render") assert.match(result.stderr, /Daemon cleanup failed/);
    if (mode === "render") assert.match(result.stderr, /Error: render failure/);
  });
}

const commands = {
  panel: { files: ["placeholder-dark-desktop.png", "placeholder-dark-narrow.png"], run: (f) => f.run() },
  badge: { files: ["badge-dark.png", "badge-light.png"], run: (f) => f.runBadge() },
};
for (const [command, { files: [first, second], run }] of Object.entries(commands)) {
  for (const mode of ["directory link", "file link", "blocked second file", "file in place of the folder"]) {
    test(`The reader keeps the previous set and outside files when the ${command} capture meets a ${mode}`, (t) => {
      const capture = fixture(t, mode);
      const { root, out } = capture;
      const outside = join(root, "outside");
      mkdirSync(outside);
      writeFileSync(join(outside, second), "original");
      if (mode === "directory link") {
        rmSync(out, { recursive: true });
        symlinkSync(outside, out);
      } else if (mode === "file link") {
        symlinkSync(join(outside, second), join(out, second));
      } else if (mode === "blocked second file") mkdirSync(join(out, second));
      const previous = mode === "file in place of the folder" ? out : join(out, first);
      if (previous === out) rmSync(out, { recursive: true });
      writeFileSync(previous, "previous");
      const before = readdirSync(outside);
      const result = run(capture);
      assert.match(result.stderr, /Unsafe output/);
      assert.equal(result.status, 1);
      assert.equal(readFileSync(previous, "utf8"), "previous");
      assert.deepEqual(readdirSync(outside), before);
      assert.equal(readFileSync(join(outside, second), "utf8"), "original");
      // The refusal comes before the daemon starts, so nothing else is written either.
      assert.equal(capture.started(), false);
    });
  }
}

test("The reader gets both badge images and no leftover staging folder", (t) => {
  const capture = fixture(t, "badge");
  writeFileSync(join(capture.out, "badge-dark.png"), "previous");
  const result = capture.runBadge();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(capture.out), ["badge-dark.png", "badge-light.png"]);
  for (const file of readdirSync(capture.out)) {
    assert.deepEqual(JSON.parse(readFileSync(join(capture.out, file), "utf8")), { clip: { x: 0, y: 0, width: 320, height: 900 } });
  }
  assert.deepEqual(readdirSync(capture.tmp), []);
});

test("The reader keeps the previous badge images when the badge capture refuses a linked asset", (t) => {
  const capture = fixture(t, "links");
  symlinkSync(join(capture.dir, "package.json"), join(capture.dir, "assets/link"));
  writeFileSync(join(capture.out, "badge-dark.png"), "previous");
  const result = capture.runBadge();
  assert.match(result.stderr, /Refusing linked plugin path/);
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(capture.out, "badge-dark.png"), "utf8"), "previous");
  assert.equal(capture.started(), false);
  assert.deepEqual(readdirSync(capture.tmp), []);
});

test("The reader's default daemon stays untouched even if the OS selects port 6767", (t) => {
  const { run, tmp } = fixture(t, "reserved");
  assert.match(run().stderr, /reserved port 6767/);
  assert.deepEqual(readdirSync(tmp), []);
});

test("The reader can capture each approved state alone or in one complete set", async () => {
  const { captures } = await import("./shots.mjs");
  const all = captures("all");
  assert.equal(new Set(all.map(shot => shot.file)).size, 57 * 6);
  for (const id of new Set(all.map(shot => shot.state))) {
    assert.deepEqual(captures(id), all.filter(shot => shot.state === id));
    assert.equal(captures(id).length, 6);
  }
  assert.equal(captures("off")[0].file, "off-dark-desktop.png");
  assert.throws(() => captures("../off"));
  assert.throws(() => captures("constructor"));
});

test("The reader sees synthetic sessions only in the temporary plugin copy", async t => {
  const { stagePlugin } = await import("./daemon.mjs");
  const work = mkdtempSync(join(tmpdir(), "plugin-copy-"));
  t.after(() => rmSync(work, { recursive: true }));
  const copy = stagePlugin(work);
  assert.equal(copy, join(work, "compass"));
  const design = join(import.meta.dirname, "..");
  const client = join(import.meta.dirname, "../../client");
  assert.equal(readFileSync(join(copy, "client/data.tsx"), "utf8"), readFileSync(join(design, "data.tsx"), "utf8"));
  assert.match(readFileSync(join(copy, "client/states.ts"), "utf8"), /Build the address form/);
  // The real plugin keeps its live panel and never gains the synthetic sessions.
  const live = readFileSync(join(client, "data.tsx"), "utf8");
  assert.match(live, /useSubscription/);
  assert.doesNotMatch(live, /from "\.\/states"|Build the address form/);
  assert.equal(existsSync(join(client, "states.ts")), false);
  assert.deepEqual(readFileSync(join(copy, "shared/compass.ts")), readFileSync(join(import.meta.dirname, "../../shared/compass.ts")));
});

test("The reader sees a 392 pixel Explorer for the approved desktop panel", async () => {
  const { panelClip } = await import("./app.mjs");
  const { captures } = await import("./shots.mjs");
  assert.deepEqual(panelClip(captures("off")[0], 392), { x: 1108, y: 0, width: 392, height: 1654 });
});

test("The reader gets the selected approved example from the installed temporary plugin at phone size", t => {
  const { tmp, out, run, log } = fixture(t, "example");
  const result = run("checking");
  assert.equal(result.status, 0, result.stderr);
  const install = log().split("\n").find(line => line.startsWith("plugin install "));
  const home = install.split(" --home ")[1];
  assert.ok(home.startsWith(join(tmp, "compass-capture-")));
  assert.equal(install, `plugin install ${join(home, "../compass")} --json --home ${home}`);
  for (const theme of ["dark", "light"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(out, `checking-${theme}-phone.png`), "utf8")), {
      selected: "checking", clip: { x: 0, y: 0, width: 390, height: 900 },
    });
  }
});

test("The reader keeps local edits behind links at both temporary plugin overlay paths", async t => {
  const { dir, root, tmp } = fixture(t, "links");
  const { stagePlugin } = await import(pathToFileURL(join(root, "daemon.mjs")));
  for (const file of ["data.tsx", "states.ts"]) {
    const local = join(dir, file);
    writeFileSync(local, "unsaved " + file);
    const target = join(dir, "client", file);
    if (file === "data.tsx") renameSync(target, target + ".old");
    symlinkSync(local, target);
  }
  const copy = stagePlugin(tmp);
  for (const file of ["data.tsx", "states.ts"]) {
    assert.equal(readFileSync(join(dir, file), "utf8"), "unsaved " + file);
    assert.deepEqual(readFileSync(join(copy, "client", file)), readFileSync(join(dir, "design", file)));
  }
});

for (const path of ["client", "client/nested", "design/data.tsx"]) {
  test(`The reader keeps source files when the temporary plugin refuses a linked ${path}`, async t => {
    const { dir, root, tmp } = fixture(t, "links");
    const { stagePlugin } = await import(pathToFileURL(join(root, "daemon.mjs")));
    const local = join(dir, "local");
    if (path === "client/nested") mkdirSync(local);
    else renameSync(join(dir, path), local);
    symlinkSync(local, join(dir, path));
    assert.throws(() => stagePlugin(tmp), /link/);
    assert.equal(readFileSync(join(dir, "client/data.tsx"), "utf8"), "original");
    assert.equal(readFileSync(join(dir, "design/data.tsx"), "utf8"), "selector");
  });
}
