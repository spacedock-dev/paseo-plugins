// No plugin request follows an HTTP redirect (3xx): each one stops with an error, and nothing it carries
// reaches the Location. The service's own redirect, a field in its JSON `enter` answer, is tested in
// relay.test.ts and origins.test.ts. Hosts are example hosts; credentials are fake.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Call, enterAnswer, httpRedirect, json, mockFetch, ORIGIN, roomCookie, SHARE, tempState, writeCredential } from "./helpers";

const ELSEWHERE = "https://elsewhere.example.test/catch";
const REFUSED = "Review answered with an HTTP redirect, which the plugin does not follow.";

let state: Awaited<ReturnType<typeof tempState>>;
beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  await state.cleanup();
});

async function loadRelay() {
  vi.resetModules();
  return import("../server/relay");
}

const entered = () => json(enterAnswer(), { cookies: [roomCookie()] });
/** mockFetch, with the redirect's Location answering 200, so a followed redirect shows up as a call there. */
const serve = (handler: (call: Call) => Response) =>
  mockFetch((call) => (call.url === ELSEWHERE ? json({ caught: true }) : handler(call)));
const action = (call: Call) => (call.body as { action?: string } | undefined)?.action;

/** Every request went only to `origin`, and none to the redirect's Location. */
function expectOnly(calls: Call[], origin: string) {
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.map((c) => new URL(c.url).origin).every((o) => o === origin)).toBe(true);
  expect(calls.some((c) => c.url.startsWith("https://elsewhere.example.test"))).toBe(false);
}

describe("an HTTP redirect is refused, not followed", () => {
  it.each([301, 302, 303, 307, 308])("enter: a %i stops with a plain error", async (status) => {
    const { openReview } = await loadRelay();
    const calls = serve(() => httpRedirect(ELSEWHERE, status));
    await expect(openReview(SHARE)).rejects.toThrow(REFUSED);
    expect(calls.map((c) => c.url)).toEqual([SHARE]);
    expect(calls[0].redirect).toBe("manual");
  });

  it("Room action: the comment, quote, name and CSRF token go only to the first address", async () => {
    const { postComment } = await loadRelay();
    const calls = serve((call) => {
      if (action(call) === "enter") return entered();
      if (action(call) === "reviewer") return json({ reviewer: { displayName: "Ada" } });
      return httpRedirect(ELSEWHERE);
    });
    const input = { shareUrl: SHARE, briefingId: "briefing:abc123", quote: "Do it.", body: "Why now?", name: "Ada" };
    await expect(postComment(input)).rejects.toThrow(REFUSED);
    expect(calls.map((c) => action(c) ?? "result")).toEqual(["enter", "reviewer", "result"]);
    expectOnly(calls, ORIGIN);
    expect(calls.every((c) => c.url === SHARE && c.redirect === "manual")).toBe(true);
    const post = calls[2];
    expect(post.headers["x-relay-room-csrf"]).toBe("csrf-1");
    expect(JSON.stringify(post.body)).toContain("Why now?");
  });

  it("Room action: a redirect on the reviewer name stops before the comment is sent", async () => {
    const { postComment } = await loadRelay();
    const calls = serve((call) => (action(call) === "enter" ? entered() : httpRedirect(ELSEWHERE, 308)));
    const input = { shareUrl: SHARE, briefingId: "briefing:abc123", quote: "Do it.", body: "Why now?", name: "Ada" };
    await expect(postComment(input)).rejects.toThrow(REFUSED);
    expect(calls.map((c) => action(c))).toEqual(["enter", "reviewer"]);
    expectOnly(calls, ORIGIN);
  });

  it.each(["results list", "result body"])(
    "publisher %s: stops with the refusal in the snapshot; the credential goes only to its own service",
    async (which) => {
      await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1", secret: "sec_1" });
      const base = `${ORIGIN}/api/briefing/briefing:abc123`;
      /** The publisher read, failing at `which` with `failure`. */
      const failingWith = (failure: () => Response) =>
        serve((call) => {
          if (call.method === "POST") return entered();
          if (call.url === `${base}/results`) {
            return which === "results list"
              ? failure()
              : json({ results: [{ resultId: "r1", receivedAt: "2026-12-01T11:00:00Z", owner: true }] });
          }
          return failure();
        });

      let relay = await loadRelay();
      const calls = failingWith(() => httpRedirect(ELSEWHERE));
      const snap = await relay.openReview(SHARE);
      // The review opens with this session's comments and says why the full list is missing.
      expect(snap.commentSource).toBe("session");
      expect(snap.publisherReadError).toBe(REFUSED);
      expectOnly(calls, ORIGIN);
      const gets = calls.filter((c) => c.method === "GET");
      expect(gets.map((c) => c.url)).toEqual(
        which === "results list" ? [`${base}/results`] : [`${base}/results`, `${base}/result/r1/result.json`],
      );
      expect(gets.every((c) => c.redirect === "manual")).toBe(true);

      // Any other failure of the same request keeps today's silent fallback.
      relay = await loadRelay();
      failingWith(() => new Response("boom", { status: 500 }));
      expect((await relay.openReview(SHARE)).publisherReadError).toBeNull();
    },
  );

  it.each([
    ["with a Location", () => httpRedirect(ELSEWHERE)],
    ["without a Location", () => new Response(JSON.stringify({ error: "moved" }), { status: 307 })],
  ])("Home's briefings list: a 307 %s sets listError to the refusal and is not followed", async (_, answer) => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1", secret: "sec_1" });
    vi.resetModules();
    const { listHome } = await import("../server/home");
    const calls = serve(answer);
    expect((await listHome()).listError).toBe(REFUSED);
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/api/briefings`]);
    expect(calls[0].redirect).toBe("manual");
  });

  it("publisher result bodies: a refused redirect wins over another failure that comes first", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1", secret: "sec_1" });
    const { openReview } = await loadRelay();
    const base = `${ORIGIN}/api/briefing/briefing:abc123`;
    let jsonFailed = false;
    const calls = serve((call) => {
      if (call.method === "POST") return entered();
      if (call.url === `${base}/results`) {
        return json({
          results: [
            { resultId: "r1", receivedAt: "2026-12-01T11:00:00Z" },
            { resultId: "r2", receivedAt: "2026-12-01T12:00:00Z", owner: true },
          ],
        });
      }
      if (call.url.endsWith("/result/r1/result.json")) {
        jsonFailed = true;
        return new Response("not json", { status: 200, headers: { "content-type": "application/json" } });
      }
      return httpRedirect(ELSEWHERE);
    });
    // r2's redirect answers only after r1's body has failed to parse.
    const inner = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input).endsWith("/result/r2/result.json")) {
          while (!jsonFailed) await new Promise((done) => setTimeout(done, 1));
          await new Promise((done) => setTimeout(done, 10));
        }
        return inner(input, init);
      }),
    );
    const snap = await openReview(SHARE);
    expect(snap.commentSource).toBe("session");
    expect(snap.publisherReadError).toBe(REFUSED);
    expectOnly(calls, ORIGIN);
  });

  it("the service's own redirect in its answer is still followed once; an HTTP redirect at the target is not", async () => {
    const { openReview } = await loadRelay();
    const target = "https://other.example.test/r/share_ONE";
    const calls = serve((call) =>
      call.url === SHARE ? json({ redirect: "https://other.example.test/" }) : httpRedirect(ELSEWHERE),
    );
    await expect(openReview(SHARE)).rejects.toThrow(REFUSED);
    expect(calls.map((c) => c.url)).toEqual([SHARE, target]);
  });
});

interface FetchCall {
  line: number;
  text: string;
  /** The second argument is an object literal with a top-level `redirect: "manual"` or `"error"`. */
  setsRedirect: boolean;
}

/** A property's key when it is written out (`name`, `"name"`, `1`), or null when it is computed. */
function keyOf(property: ts.ObjectLiteralElementLike): string | null {
  if (ts.isSpreadAssignment(property) || !property.name) return null;
  const name = property.name;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : null;
}

/**
 * True for an object literal whose own top-level `redirect` is "manual" or "error", with nothing after it
 * that could replace it: no spread, no computed or other unresolvable key, no later `redirect` of any kind.
 */
function setsRedirect(options: ts.Expression | undefined): boolean {
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  let ok = false;
  for (const property of options.properties) {
    const key = keyOf(property);
    // A spread or a key this scan cannot resolve may override an earlier setting.
    if (key === null) ok = false;
    if (key !== "redirect") continue;
    const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
    ok = !!value && ts.isStringLiteralLike(value) && (value.text === "manual" || value.text === "error");
  }
  return ok;
}

/** Every call of `fetch` (or `<anything>.fetch`) in TypeScript `source`, read with the compiler's parser. */
function fetchCalls(source: string, fileName = "source.ts"): FetchCall[] {
  const kind = /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JSX : ts.ScriptKind.TSX;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const out: FetchCall[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name === "fetch") {
        out.push({
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          text: node.getText(file),
          setsRedirect: setsRedirect(node.arguments[1]),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Every server source extension; ESLint's config lints the same set. */
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

/** Every fetch call in every source file under `dir`. */
async function scanDir(dir: string): Promise<Array<{ file: string } & FetchCall>> {
  const found: Array<{ file: string } & FetchCall> = [];
  for (const file of (await readdir(dir, { recursive: true })).filter((f) => SOURCE.test(f)).sort()) {
    for (const call of fetchCalls(await readFile(join(dir, file), "utf8"), file)) found.push({ file, ...call });
  }
  return found;
}

const missingIn = (found: Array<{ file: string } & FetchCall>) =>
  found.filter((f) => !f.setsRedirect).map((f) => `${f.file}:${f.line} ${f.text}`);

describe("every request sets a redirect mode", () => {
  it("lists each fetch( call in server/ and requires a top-level redirect: \"manual\" or \"error\"", async () => {
    const found = await scanDir(fileURLToPath(new URL("../server/", import.meta.url)));
    // relay.ts's request() is the only one; a new one is checked too.
    expect(found.map((f) => f.file)).toEqual(expect.arrayContaining(["relay.ts"]));
    expect(missingIn(found)).toEqual([]);
  });

  it("scans every source extension, including .mts and .js", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdr-scan-"));
    try {
      for (const name of ["a.ts", "b.mts", "c.js", "d.cjs", "e.mjs", "f.cts", "g.tsx", "notes.md"]) {
        await writeFile(join(dir, name), "export const probe = () => fetch(url);\n");
      }
      expect(missingIn(await scanDir(dir)).map((m) => m.split(":")[0])).toEqual(
        ["a.ts", "b.mts", "c.js", "d.cjs", "e.mjs", "f.cts", "g.tsx"],
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["a commented-out option", 'fetch(url, { headers: { accept: "application/json" }, // redirect: "manual"\n});'],
    ["redirect inside a nested object", 'fetch(url, { headers: { redirect: "manual" } });'],
    ["no second argument", "fetch(url);"],
    ["an identifier as the options", "fetch(url, init);"],
    ["only a spread", "fetch(url, { ...init });"],
    ["a spread after the setting", 'fetch(url, { redirect: "manual", ...init });'],
    ["redirect: \"follow\"", 'fetch(url, { redirect: "follow" });'],
    ["a call on an object", "globalThis.fetch(url, { headers });"],
    ["a computed key after the setting", 'const key: string = "redirect"; fetch(url, { redirect: "manual", [key]: "follow" });'],
    ["a computed string key after the setting", 'fetch(url, { redirect: "error", ["redirect"]: "follow" });'],
    ["a shorthand redirect after the setting", 'fetch(url, { redirect: "manual", redirect });'],
    ["a getter after the setting", 'fetch(url, { redirect: "manual", get redirect() { return "follow"; } });'],
  ])("the scan reports %s", (_, source) => {
    const calls = fetchCalls(source);
    expect(calls).toHaveLength(1);
    expect(calls[0].setsRedirect).toBe(false);
  });

  it.each([
    ['redirect: "manual"', 'fetch(url, { headers, redirect: "manual" });'],
    ['redirect: "error"', 'fetch(`${origin}/x`, { redirect: "error", signal });'],
    ["a spread before the setting", 'fetch(url, { ...init, redirect: "manual" });'],
    ["a computed key before the setting", 'fetch(url, { [key]: 1, redirect: "manual" });'],
  ])("the scan passes %s", (_, source) => {
    const calls = fetchCalls(source);
    expect(calls).toHaveLength(1);
    expect(calls[0].setsRedirect).toBe(true);
  });

  it("the scan ignores names that only end in fetch", () => {
    expect(fetchCalls("query.refetch(); prefetch(url);")).toEqual([]);
  });
});

describe("ESLint allows fetch only in relay.ts, in every plugin source file", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const MESSAGE = "Use request() in relay.ts; plugin requests must refuse HTTP redirects.";

  /** The fetch-rule messages ESLint gives `code` as if it were the file at `path` (nothing is written). */
  async function lint(path: string, code: string): Promise<string[]> {
    const eslint = new ESLint({ cwd: root });
    const [result] = await eslint.lintText(code, { filePath: join(root, path) });
    // A path no config covers comes back as one "File ignored" warning; that must not happen here.
    expect(result.messages.filter((m) => m.ruleId === null)).toEqual([]);
    return result.messages
      .filter((m) => m.ruleId === "no-restricted-globals" || m.ruleId === "no-restricted-properties")
      .map((m) => `${m.ruleId}: ${m.message}`);
  }

  it.each([
    ["fetch in a new file", "server/probe.mts", 'export const probe = () => fetch("https://x.example.test");\n'],
    ["an alias of fetch", "server/probe.js", 'const f = fetch;\nexport const probe = () => f("https://x.example.test");\n'],
    ["globalThis.fetch", "server/probe.ts", 'export const probe = () => globalThis.fetch("https://x.example.test");\n'],
    ["window.fetch", "server/nested/probe.cjs", 'module.exports = () => window.fetch("https://x.example.test");\n'],
    ["fetch in a .tsx file", "server/probe.tsx", 'export const probe = () => fetch("https://x.example.test", { redirect: "manual" });\n'],
    ["fetch in a .cts file", "server/probe.cts", 'export const probe = () => fetch("https://x.example.test");\n'],
    ["fetch in index.server.ts", "index.server.ts", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in a shared/ helper", "shared/load-json.ts", "export const loadJson = async (url: string) => (await fetch(url)).json();\n"],
    ["fetch in a client/ file", "client/probe.tsx", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in index.client.tsx", "index.client.tsx", "export const probe = (url: string) => globalThis.fetch(url);\n"],
    ["fetch in a new top-level folder", "lib/probe.ts", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in scripts/", "scripts/probe.mjs", "export const probe = (url) => fetch(url);\n"],
    ["fetch in review.config.ts (not a tool config file)", "review.config.ts", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in a nested vitest.config.mts", "server/vitest.config.mts", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in a .mjs file", "server/probe.mjs", 'export const probe = () => self.fetch("https://x.example.test");\n'],
  ])("reports %s", async (_, path, code) => {
    const messages = await lint(path, code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(MESSAGE);
  }, 30_000);

  it.each(["test/probe.ts", "eslint.config.mjs", "vitest.config.mts"])("leaves %s out of the ban", async (path) => {
    expect(await lint(path, "export const probe = (url) => fetch(url);\n")).toEqual([]);
  }, 30_000);

  const requestCode =
    'export async function request(url: string, init: RequestInit): Promise<Response> {\n' +
    '  return fetch(url, { ...init, redirect: "manual" });\n}\n';

  it("allows request() in server/relay.ts", async () => {
    expect(await lint("server/relay.ts", requestCode)).toEqual([]);
  }, 30_000);

  it("reports the same code in server/home.ts, which now uses request()", async () => {
    expect(await lint("server/home.ts", requestCode)).toEqual([expect.stringContaining(MESSAGE)]);
  }, 30_000);
});
