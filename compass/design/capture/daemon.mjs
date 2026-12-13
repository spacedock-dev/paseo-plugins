import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { constants, copyFileSync, cpSync, lstatSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startBoard } from "./demo.mjs";

const cli = fileURLToPath(new URL("./node_modules/.bin/paseo", import.meta.url));
const plugin = fileURLToPath(new URL("../../", import.meta.url));
const execute = promisify(execFile);

export function environment(work) {
  return {
    PATH: process.env.PATH,
    HOME: work,
    COMPASS_HOME: join(work, ".compass"),
    PASEO_HOME: join(work, ".paseo"),
  };
}

export function stagePlugin(work) {
  const copy = join(work, "compass");
  const overlays = ["data.tsx", "states.ts"];
  const skipped = new Set(overlays.map(file => join(plugin, "client", file)));
  function rejectLink(path) {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Refusing linked plugin path: ${path}`);
  }
  mkdirSync(copy);
  for (const path of ["paseo-plugin.json", "package.json", "assets", "index.client.tsx", "index.server.ts", "client", "server", "shared"]) {
    cpSync(join(plugin, path), join(copy, path), {
      recursive: true,
      filter(source) {
        // Never bring an overlay destination (including a link to a local edit) into the copy.
        if (skipped.has(source)) return false;
        rejectLink(source);
        return true;
      },
    });
  }
  rejectLink(join(plugin, "design"));
  for (const file of overlays) {
    const source = join(plugin, "design", file);
    rejectLink(source);
    copyFileSync(source, join(copy, "client", file), constants.COPYFILE_EXCL);
  }
  return copy;
}

export async function withDaemon(work, signal, run, source = plugin) {
  const env = environment(work);
  mkdirSync(env.COMPASS_HOME);
  const paseo = (...args) => {
    const stopping = args[1] === "stop";
    return execute(cli, [...args, "--home", env.PASEO_HOME], { env, cwd: work,
      ...(stopping ? { timeout: 10000, killSignal: "SIGKILL" } : { signal }),
    });
  };
  const board = await startBoard(env.COMPASS_HOME);
  try {
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    socket.close();
    if (port === 6767) throw new Error("Refusing reserved port 6767");
    const host = `127.0.0.1:${port}`;
    await paseo("daemon", "config", "set", "daemon.listen", host, "--string");
    await paseo("daemon", "config", "set", "daemon.relay.enabled", "false");
    await paseo("daemon", "config", "set", "pluginsEnabled", "true");
    await paseo("daemon", "config", "set", "features.webUi.enabled", "true");
    let completed = false;
    try {
      await paseo("daemon", "start", "--timeout", "180");
      await paseo("plugin", "install", source, "--json");
      const project = join(work, "Field Notes");
      mkdirSync(project);
      await paseo("workspace", "create", "--isolation", "local", "--path", project, "--title", "Demo", "--json");
      await run(host);
      completed = true;
    } finally {
      // Only the CLI for this temporary home has authority to force its daemon down.
      const stop = (...flags) => paseo("daemon", "stop", "--timeout", "3", ...flags);
      const cleanup = stop().catch(() => stop()).catch(() => stop("--force"));
      if (completed) await cleanup;
      else await cleanup.catch((error) => console.error("Daemon cleanup failed", error.message));
    }
  } finally {
    board.close();
  }
}
