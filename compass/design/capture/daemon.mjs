import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startBoard } from "./demo.mjs";

const cli = fileURLToPath(new URL("./node_modules/.bin/paseo", import.meta.url));
const plugin = fileURLToPath(new URL("../../", import.meta.url));

export function environment(work) {
  return {
    PATH: process.env.PATH,
    HOME: work,
    COMPASS_HOME: join(work, ".compass"),
    PASEO_HOME: join(work, ".paseo"),
  };
}

export async function withDaemon(work, run) {
  const env = environment(work);
  mkdirSync(env.COMPASS_HOME);
  const paseo = (...args) => execFileSync(cli, [...args, "--home", env.PASEO_HOME], { env, cwd: work, stdio: "ignore" });
  const board = await startBoard(env.COMPASS_HOME);
  try {
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const host = `127.0.0.1:${socket.address().port}`;
    socket.close();
    paseo("daemon", "config", "set", "daemon.listen", host, "--string");
    paseo("daemon", "config", "set", "daemon.relay.enabled", "false");
    paseo("daemon", "config", "set", "pluginsEnabled", "true");
    paseo("daemon", "config", "set", "features.webUi.enabled", "true");
    try {
      paseo("daemon", "start", "--timeout", "180");
      paseo("plugin", "install", plugin, "--json");
      const project = join(work, "Field Notes");
      mkdirSync(project);
      paseo("workspace", "create", "--isolation", "local", "--path", project, "--title", "Demo", "--json");
      await run(host);
    } finally {
      paseo("daemon", "stop");
    }
  } finally {
    board.close();
  }
}
