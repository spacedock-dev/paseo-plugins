// No plugin request follows an HTTP redirect (3xx): each one stops with an error, and nothing it carries
// reaches the Location. The service's own redirect, a field in its JSON `enter` answer, is tested in
// relay.test.ts and origins.test.ts. Hosts are example hosts; credentials are fake.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

  it("Home's briefings list: a redirect sets listError and is not followed", async () => {
    await writeCredential(state.dir, ORIGIN, { deviceId: "dev_1", secret: "sec_1" });
    vi.resetModules();
    const { listHome } = await import("../server/home");
    const calls = serve(() => httpRedirect(ELSEWHERE));
    expect((await listHome()).listError).toBe("fetch failed");
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/api/briefings`]);
    expect(calls[0].redirect).toBe("error");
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

/** True for an object literal whose own top-level `redirect` is "manual" or "error", after any spread. */
function setsRedirect(options: ts.Expression | undefined): boolean {
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  let ok = false;
  for (const property of options.properties) {
    // A later spread may override an earlier setting.
    if (ts.isSpreadAssignment(property)) ok = false;
    if (!ts.isPropertyAssignment(property)) continue;
    const name = property.name;
    const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
    if (key !== "redirect") continue;
    const value = property.initializer;
    ok = ts.isStringLiteralLike(value) && (value.text === "manual" || value.text === "error");
  }
  return ok;
}

/** Every call of `fetch` (or `<anything>.fetch`) in TypeScript `source`, read with the compiler's parser. */
function fetchCalls(source: string, fileName = "source.ts"): FetchCall[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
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

describe("every request sets a redirect mode", () => {
  it("lists each fetch( call in server/ and requires a top-level redirect: \"manual\" or \"error\"", async () => {
    const dir = fileURLToPath(new URL("../server/", import.meta.url));
    const found: Array<{ file: string } & FetchCall> = [];
    for (const file of (await readdir(dir, { recursive: true })).filter((f) => /\.tsx?$/.test(f)).sort()) {
      for (const call of fetchCalls(await readFile(join(dir, file), "utf8"), file)) found.push({ file, ...call });
    }
    // relay.ts's request() and home.ts's briefings list are the only two; a new one is checked too.
    expect(found.map((f) => f.file)).toEqual(expect.arrayContaining(["home.ts", "relay.ts"]));
    const missing = found.filter((f) => !f.setsRedirect).map((f) => `${f.file}:${f.line} ${f.text}`);
    expect(missing).toEqual([]);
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
  ])("the scan reports %s", (_, source) => {
    const calls = fetchCalls(source);
    expect(calls).toHaveLength(1);
    expect(calls[0].setsRedirect).toBe(false);
  });

  it.each([
    ['redirect: "manual"', 'fetch(url, { headers, redirect: "manual" });'],
    ['redirect: "error"', 'fetch(`${origin}/x`, { redirect: "error", signal });'],
    ["a spread before the setting", 'fetch(url, { ...init, redirect: "manual" });'],
  ])("the scan passes %s", (_, source) => {
    const calls = fetchCalls(source);
    expect(calls).toHaveLength(1);
    expect(calls[0].setsRedirect).toBe(true);
  });

  it("the scan ignores names that only end in fetch", () => {
    expect(fetchCalls("query.refetch(); prefetch(url);")).toEqual([]);
  });
});
