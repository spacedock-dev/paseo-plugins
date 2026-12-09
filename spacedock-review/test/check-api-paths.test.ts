// scripts/check-api.mjs lets a Review service path into code only through PATHS in shared/review-paths.ts.
// Each case below is one way to write such a path by hand, or one thing that only looks like it. All of them
// are written into one temp copy of the package, the script runs on it once, and each case names the lines
// the script must report in its files: none for a case that is allowed.
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

interface Case {
  name: string;
  /** The files of the case, by path in the package. */
  files: Record<string, string>;
  /** What the script must report: `file:line` for each. Empty when the case is allowed. */
  reported: string[];
}

const lines = (...source: string[]) => `${source.join("\n")}\n`;

const cases: Case[] = [
  // ---------------------------------------------------------------- written by hand
  {
    name: "a whole address given to new URL",
    files: { "server/p01.ts": lines('export const url = new URL("https://review.spacedock.md/api/briefings");') },
    reported: ["server/p01.ts:1"],
  },
  {
    name: "a whole address in a string",
    files: { "client/p02.ts": lines('export const link = "https://review.spacedock.md/r/abc";') },
    reported: ["client/p02.ts:1"],
  },
  {
    name: "a whole address whose pathname only becomes a service path once resolved",
    files: { "server/p03.ts": lines('export const url = "https://review.spacedock.md/v1/../api/briefings";') },
    reported: ["server/p03.ts:1"],
  },
  {
    name: "a whole address with a part filled in at run time",
    files: { "server/p04.ts": lines("export const url = (id: string) => `https://review.spacedock.md/api/briefing/${id}/results`;") },
    reported: ["server/p04.ts:1"],
  },
  {
    name: "a template after the origin",
    files: { "server/p05.ts": lines("export const url = (origin: string) => `${origin}/api/briefings`;") },
    reported: ["server/p05.ts:1"],
  },
  {
    name: "a template whose path is itself split by a constant",
    files: {
      "server/p06.ts": lines('const AREA = "api";', "export const url = (origin: string) => `${origin}/${AREA}/briefings`;"),
    },
    reported: ["server/p06.ts:2"],
  },
  {
    name: "a concatenation",
    files: { "server/p07.ts": lines('export const url = (origin: string, id: string) => origin + "/r/" + id;') },
    reported: ["server/p07.ts:1"],
  },
  {
    name: "a route split across constant strings",
    files: {
      "server/p08.ts": lines('const HEAD = "/ap";', 'const TAIL = "i/briefings";', "", "export const path = HEAD + TAIL;"),
    },
    reported: ["server/p08.ts:4"],
  },
  {
    name: "a route split across constants of another file",
    files: {
      "shared/p09-parts.ts": lines('export const HEAD = "/.well";', 'export const NAMES = { tail: "-known/oauth-authorization-server" } as const;'),
      "server/p09.ts": lines('import { HEAD, NAMES } from "../shared/p09-parts";', "", "export const path = `${HEAD}${NAMES.tail}`;"),
    },
    reported: ["server/p09.ts:3"],
  },
  {
    name: "a concatenation split by a comment and over lines",
    files: {
      "server/p10.ts": lines("export const path =", '  "/api" /* the service */ +', '  "/briefings";'),
    },
    reported: ["server/p10.ts:2"],
  },
  {
    name: "a path wrapped in parentheses and `as const`",
    files: { "shared/p11.ts": lines('export const path = ("/api/briefings" as const);') },
    reported: ["shared/p11.ts:1"],
  },
  {
    name: "a path joined from a list",
    files: { "server/p12.ts": lines('export const path = ["", "api", "briefings"].join("/");') },
    reported: ["server/p12.ts:1"],
  },
  {
    name: "a path made with concat()",
    files: { "server/p13.ts": lines('export const path = "/ap".concat("i/", "briefings");') },
    reported: ["server/p13.ts:1"],
  },
  {
    name: "new URL with a base: a path from the root",
    files: { "server/p14.ts": lines('export const url = (origin: string) => new URL("/api/briefings", origin);') },
    reported: ["server/p14.ts:1"],
  },
  {
    name: "new URL with a base: a path with no leading slash",
    files: { "server/p15.ts": lines('export const url = (origin: string) => new URL("api/briefings", origin);') },
    reported: ["server/p15.ts:1"],
  },
  {
    name: "new URL with a base: a relative path built from an id",
    files: { "server/p16.ts": lines('export const url = (origin: string, id: string) => new URL("./r/" + id, origin);') },
    reported: ["server/p16.ts:1"],
  },
  {
    name: "new URL with a base: the path in a constant",
    files: {
      "server/p17.ts": lines('const LIST = "api/briefings";', "export const url = (origin: string) => new URL(LIST, origin);"),
    },
    reported: ["server/p17.ts:2"],
  },
  {
    name: "fetch with a string",
    files: { "server/p18.ts": lines('export const list = () => fetch("api/briefings");') },
    reported: ["server/p18.ts:1"],
  },
  {
    name: "fetch with a template",
    files: { "server/p19.ts": lines("export const list = (origin: string) => fetch(`${origin}/api/briefings`, { redirect: \"error\" });") },
    reported: ["server/p19.ts:1"],
  },
  {
    name: "a fetch method, with the address in a constant",
    files: {
      "server/p20.ts": lines(
        'const METADATA = ".well-known/oauth-authorization-server";',
        "export const read = (http: { fetch(url: string): Promise<unknown> }) => http.fetch(METADATA);",
      ),
    },
    reported: ["server/p20.ts:2"],
  },
  {
    name: "a path in a JSX attribute",
    files: { "client/p21.tsx": lines('export const Link = () => <a href="/r/abc">open</a>;') },
    reported: ["client/p21.tsx:1"],
  },
  {
    name: "a path in one branch of a choice",
    files: { "server/p22.ts": lines("export const path = (list: boolean) =>", '  list ? "/api/briefings" : "/pair";') },
    reported: ["server/p22.ts:2"],
  },
  {
    name: "an address with a space in it, where it is used as one",
    files: { "server/p24.ts": lines('export const url = (origin: string) => new URL("api/briefings?q=a b", origin);') },
    reported: ["server/p24.ts:1"],
  },
  {
    name: "two paths in one file, each on its own line",
    files: {
      "server/p23.ts": lines("// The paths this file used to spell.", 'export const a = "/api/briefing";', "", "export const b = (origin: string) => `${origin}/r/x`;"),
    },
    reported: ["server/p23.ts:2", "server/p23.ts:4"],
  },

  // ---------------------------------------------------------------- allowed
  {
    name: "allowed: comments that name a path, after code too",
    files: {
      "server/a01.ts": lines(
        "// GET /api/briefings lists the shares.",
        "/* `${origin}/r/${id}` is the share address. */",
        '/** Reads "/.well-known/oauth-authorization-server". */',
        'export const one = 1; // "/api/briefings"',
        'export const two = 2; /* "/r/abc" */',
      ),
    },
    reported: [],
  },
  {
    name: "allowed: help text and examples that name an address inside a sentence",
    files: {
      "server/a02.ts": lines(
        'export const help = "Share link: https://review.spacedock.md/r/<id>";',
        "export const more =",
        '  "When you have a share link (" +',
        '  "https://review.spacedock.md/r/...) show it with the card. " +',
        '  "The service lists shares at GET /api/briefings.";',
        "export const told = (host: string) => `Open https://${host}/r/ links in the panel.`;",
        'export const listed = "/api/briefings lists the shares of this device.";',
      ),
    },
    reported: [],
  },
  {
    name: "allowed: patterns that recognise a link",
    files: {
      "shared/a03.ts": lines(
        "export const SHARE = /https:\\/\\/[A-Za-z0-9.-]+\\/r\\/[A-Za-z0-9_-]{1,128}/g;",
        "export const isApi = (pathname: string) => /^\\/api\\//.test(pathname);",
      ),
    },
    reported: [],
  },
  {
    name: "allowed: paths that come from PATHS",
    files: {
      "server/a04.ts": lines(
        'import { PATHS, SHARE_PREFIX, reviewUrl } from "../shared/review-paths";',
        "",
        "export const a = (origin: string) => `${origin}${PATHS.briefings}`;",
        "export const b = (origin: string) => new URL(PATHS.pairIntent, origin);",
        'export const c = (origin: string) => reviewUrl(origin, "GET", PATHS.briefings);',
        "export const d = (origin: string, id: string) => origin + SHARE_PREFIX + id;",
        "export const e = (origin: string) => fetch(`${origin}${PATHS.deviceBinding}`);",
      ),
    },
    reported: [],
  },
  {
    name: "allowed: paths that are not the service's",
    files: {
      "server/a05.ts": lines(
        'export const a = "/pair/intent/";',
        'export const b = "/apiary/list";',
        'export const c = "/rx/1";',
        'export const d = "v1/api/briefings";',
        'export const e = "https://review.spacedock.md/pair";',
        'export const f = (origin: string) => new URL("pair/intent", origin);',
        "export const g = (link: string) => new URL(link).pathname;",
        "export const h = (url: string) => fetch(url);",
      ),
    },
    reported: [],
  },
  {
    name: "allowed: an import and text between JSX tags",
    files: {
      "client/a06.tsx": lines('import { PATHS } from "../shared/review-paths";', "", "export const Note = () => <p>/r/ links open here, as {PATHS.room} does.</p>;"),
    },
    reported: [],
  },
];

describe("check-api: a Review path reaches code only through PATHS", () => {
  let tmp: string;
  let code = 0;
  let output = "";

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "sdr-paths-"));
    for (const entry of ["openapi", "client", "server", "shared", "index.client.tsx", "index.server.ts"]) {
      await cp(join(root, entry), join(tmp, entry), { recursive: true });
    }
    for (const { files } of cases) {
      for (const [file, source] of Object.entries(files)) await writeFile(join(tmp, file), source);
    }
    try {
      const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/check-api.mjs"), tmp]);
      output = stdout + stderr;
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string };
      code = e.code ?? 1;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
  }, 120_000);
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  /** The `file:line` of each path the script reported. */
  const reported = () =>
    output
      .split("\n")
      .map((line) => /^check-api: (\S+:\d+): a Review path written by hand; use PATHS in shared\/review-paths\.ts$/.exec(line)?.[1])
      .filter((at): at is string => at !== undefined);

  it.each(cases)("$name", ({ files, reported: expected }) => {
    const mine = reported().filter((at) => Object.keys(files).includes(at.slice(0, at.lastIndexOf(":"))));
    expect(mine).toEqual(expected);
  });

  it("reports nothing else, and fails", () => {
    expect(code).toBe(1);
    expect(output.split("\n").filter(Boolean)).toHaveLength(cases.flatMap((c) => c.reported).length);
    expect(reported()).toHaveLength(cases.flatMap((c) => c.reported).length);
  });
});
