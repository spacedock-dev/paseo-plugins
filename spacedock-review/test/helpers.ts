// Test helpers: a temporary XDG_STATE_HOME and a scripted fetch. Every credential here is fake.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

/** The public service: its links always count, paired or not. */
export const ORIGIN = "https://review.spacedock.md";
export const SHARE = `${ORIGIN}/r/share_ONE`;

/** Points XDG_STATE_HOME at a fresh temp directory; returns it and a cleanup function. */
export async function tempState(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "sdr-test-"));
  vi.stubEnv("XDG_STATE_HOME", dir);
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }) };
}

export function rrDir(state: string): string {
  return join(state, "subspace", "relay");
}

export async function writeCredential(
  state: string,
  origin: string,
  credential: unknown = { deviceId: "dev_FAKE", secret: "sec_FAKE" },
): Promise<void> {
  await mkdir(rrDir(state), { recursive: true });
  const body = typeof credential === "string" ? credential : JSON.stringify(credential);
  await writeFile(join(rrDir(state), `${encodeURIComponent(origin)}.json`), body);
}

export function json(body: unknown, init: ResponseInit & { cookies?: string[] } = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  for (const cookie of init.cookies ?? []) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { ...init, headers });
}

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  /** The request's `redirect` setting, as given (undefined means the default, "follow"). */
  redirect: RequestInit["redirect"];
}

/**
 * Replaces global fetch with `handler`, recording every call. A 3xx answer with a Location is handled as
 * Node's fetch does: followed (and the next hop recorded) under "follow" or no setting, a TypeError under
 * "error", and returned as is under "manual".
 */
export function mockFetch(handler: (call: Call, index: number) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const raw = typeof init.body === "string" ? init.body : undefined;
      let body: unknown = raw;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        // Keep the raw text.
      }
      let url = String(input);
      for (let hop = 0; hop <= 20; hop += 1) {
        const call = { url, method: init.method ?? "GET", headers, body, redirect: init.redirect };
        calls.push(call);
        const response = await handler(call, calls.length - 1);
        const location = response.headers.get("location");
        if (response.status < 300 || response.status > 399 || !location) return response;
        if (init.redirect === "manual") return response;
        if (init.redirect === "error") throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
        url = new URL(location, url).href;
      }
      throw new TypeError("fetch failed", { cause: new Error("redirect count exceeded") });
    }),
  );
  return calls;
}

/** An HTTP redirect answer to `location`. */
export function httpRedirect(location: string, status = 307): Response {
  return new Response(null, { status, headers: { location } });
}

/** A minimal Room `enter` answer. */
export function enterAnswer(overrides: Record<string, unknown> = {}, read: Record<string, unknown> = {}) {
  return {
    csrfToken: "csrf-1",
    briefingId: "briefing:abc123",
    anonymousAlias: "Quiet Otter",
    decided: null,
    read: {
      briefingId: "briefing:abc123",
      version: 2,
      publishedAt: "2026-12-01T10:00:00Z",
      question: "Ship the plan?",
      anonymousAlias: "Quiet Otter",
      briefing: { artifactId: "artifact:1", uri: "plan.md", artifactMediaType: "text/markdown", rev: "r1", artifactSha256: "0B98F82" + "a".repeat(57) },
      artifactBytesBase64: Buffer.from("# Plan\n\nDo it.").toString("base64"),
      submissions: [],
      feedbackSharing: { peersAvailable: false },
      ...read,
    },
    ...overrides,
  };
}

export const roomCookie = (value = "cookie-1") => `relay_room_session=${value}; Path=/; HttpOnly; Secure`;
