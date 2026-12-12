import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { request } from "../../server/request.ts";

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
  assert.deepEqual(await (await request(origin + "/api/health")).json(), { port, version: "0.0.0-demo" });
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
    assert.equal(await http({ request: () => ({ url }), abort: () => false, continue: () => true }), target === host);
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
  const { environment } = await import("./daemon.mjs");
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
