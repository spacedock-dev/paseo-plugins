import fs from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Failure } from "../shared/compass";
import { request, type Peer, type Reply } from "./request";

export class Refusal {
  constructor(readonly state: Failure["state"]) {}
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

export function active(signal: AbortSignal) {
  if (signal.aborted) throw new Refusal("unavailable");
}

async function candidates(signal: AbortSignal) {
  // Host settings are writable by paired apps. Only daemon configuration may set a path.
  const home = process.env.PASEO_COMPASS_HOME || process.env.COMPASS_HOME || join(homedir(), ".compass");
  active(signal);
  const directory = await fs.opendir(home).catch(() => { throw new Refusal("home-missing"); });
  const files: { port: number; age: number }[] = [];
  let scanned = 0;
  for await (const { name } of directory) {
    active(signal);
    if (++scanned > 4096) throw new Refusal("unavailable");
    const match = /^compass-([1-9][0-9]{0,4})\.json$/.exec(name);
    if (!match || Number(match[1]) > 65535) continue;
    const stat = await fs.lstat(join(home, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw new Refusal("unavailable");
    });
    active(signal);
    if (stat?.isFile()) files.push({ port: Number(match[1]), age: stat.mtimeMs });
  }
  active(signal);
  return files.sort((a, b) => b.age - a.age || a.port - b.port);
}

// 3.8.0 had the routes, but on a long Claude Code history it answered every new
// session as ambiguous. 3.8.1 is the first release a reader can rely on.
function compatible(version: unknown) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.split(".").map(Number);
  return major > 3 || (major === 3 && (minor > 8 || (minor === 8 && patch >= 1)));
}

export async function discover(signal: AbortSignal, peer?: Peer, pinnedPort?: number) {
  for (const { port } of await candidates(signal)) {
    if (signal.aborted) throw new Refusal("unavailable");
    const base = `http://127.0.0.1:${port}`;
    const connection = pinnedPort === undefined || pinnedPort === port ? peer : undefined;
    const reply = await request(base + "/api/health", undefined, signal, connection).catch(() => null);
    active(signal);
    const health = object(reply?.body);
    if (reply?.status !== 200 || health.ok !== true || health.port !== port) continue;
    if (!compatible(health.version)) throw new Refusal("update-compass");
    peer?.pin();
    const instance = [port, health.started, health.pid, health.version];
    return {
      port, instance,
      get: async (path: string) => admitted(await request(base + path, undefined, signal, peer)),
      async post(path: string, data: object) {
        if (!peer || !Number.isSafeInteger(health.pid) || typeof health.started !== "number") {
          throw new Refusal("changed");
        }
        // The final agent lookup may have outlived the board or its marker.
        // Verify the same instance on the pinned connection, then write once.
        const current = await discover(signal, peer, port).catch(() => null);
        active(signal);
        if (!current || current.instance.some((value, i) => value !== instance[i])) throw new Refusal("changed");
        return request(base + path, data, signal, peer);
      },
    };
  }
  throw new Refusal("no-board");
}

function admitted({ status, body }: Reply) {
  if (status === 403) throw new Refusal("forbidden");
  if (status >= 500 || status === 429) throw new Refusal("unavailable");
  const { contract_version: version, reason } = object(body);
  if (version !== 1) {
    throw new Refusal(typeof version === "number" && version > 1 ? "update-plugin" : "update-compass");
  }
  if (status === 400 && reason === "invalid-request") throw new Refusal("invalid-request");
  if (status === 404 && reason === "not-found") throw new Refusal("not-found");
  if (status === 409 && reason === "changed") throw new Refusal("retry");
  if (status === 409 && reason === "ambiguous") throw new Refusal("ambiguous");
  if (status !== 200) throw new Refusal("unavailable");
  return object(body);
}

export function required<T>(schema: z.ZodType<T>, body: unknown) {
  const result = schema.safeParse(body);
  if (!result.success) throw new Refusal("update-compass");
  return result.data;
}
