import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Failure } from "../shared/compass";
import { request, type Reply } from "./request";

export class Refusal {
  constructor(readonly state: Failure["state"]) {}
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

async function candidates() {
  // Host settings are writable by paired apps. Only daemon configuration may set a path.
  const home = process.env.PASEO_COMPASS_HOME || process.env.COMPASS_HOME || join(homedir(), ".compass");
  const names = await readdir(home).catch(() => { throw new Refusal("home-missing"); });
  const files: { port: number; age: number }[] = [];
  for (const name of names) {
    const match = /^compass-([1-9][0-9]{0,4})\.json$/.exec(name);
    if (!match || Number(match[1]) > 65535) continue;
    const stat = await lstat(join(home, name)).catch(() => null);
    if (stat?.isFile()) files.push({ port: Number(match[1]), age: stat.mtimeMs });
  }
  return files.sort((a, b) => b.age - a.age || a.port - b.port);
}

// The last pre-Paseo tag is 3.7.1. Pin the inclusive floor when Compass cuts v1.
function compatible(version: unknown) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.split(".").map(Number);
  return major > 3 || (major === 3 && (minor > 7 || (minor === 7 && patch > 1)));
}

export async function discover(signal: AbortSignal) {
  for (const { port } of await candidates()) {
    if (signal.aborted) throw new Refusal("unavailable");
    const base = `http://127.0.0.1:${port}`;
    const reply = await request(base + "/api/health", undefined, signal).catch(() => null);
    const health = object(reply?.body);
    if (reply?.status !== 200 || health.ok !== true || health.port !== port) continue;
    if (!compatible(health.version)) throw new Refusal("update-compass");
    return {
      port, instance: [port, health.started, health.pid],
      get: async (path: string) => admitted(await request(base + path, undefined, signal)),
      post: (path: string, data: object) => request(base + path, data, signal),
    };
  }
  throw new Refusal("no-board");
}

// Only published data crosses the RPC boundary. Drop admission fields even if
// a newer board adds them inside e.g. a citation, job or disclosure.
export function published(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(published);
  if (!value || typeof value !== "object") return value;
  const fields = Object.entries(value).filter(([key]) =>
    /^(?:window|generation_reserve|cli_reserve|estimated_system)_tokens$/.test(key) ||
    !/token|secret|capabilit|receipt|authorization|credential|cookie|admission|__proto__|prototype|constructor/i.test(key));
  return Object.fromEntries(fields.map(([key, item]) => [key, published(item)]));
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
  if (status === 409 && reason === "ambiguous") throw new Refusal("ambiguous");
  if (status !== 200) throw new Refusal("unavailable");
  return object(published(body));
}

export function required<T>(schema: z.ZodType<T>, body: unknown) {
  const result = schema.safeParse(body);
  if (!result.success) throw new Refusal("update-compass");
  return result.data;
}
