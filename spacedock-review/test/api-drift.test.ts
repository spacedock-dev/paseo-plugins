// A change in the service's OpenAPI document is caught before it ships: the committed types are what the
// pinned document generates, and a document that renames or retypes a reply field the plugin reads, or moves
// a path or method it calls, fails the typecheck at the call that uses it. Each case edits a copy of the
// document, generates types from it into a temp folder, and typechecks the plugin's server code against them.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const SPEC = join(root, "openapi/review-api.json");
const GENERATED = join(root, "shared/generated/review-api.d.ts");

// OpenAPI documents are loosely shaped JSON; the cases below reach into one by key.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Spec = any;

let tmp: string;
let pinned: string;
let previous: ts.Program | undefined;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "sdr-drift-"));
  pinned = await readFile(SPEC, "utf8");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** The types the generator makes from the pinned document after `edit` changed a copy of it. */
async function generate(name: string, edit: (spec: Spec) => void): Promise<string> {
  const spec = JSON.parse(pinned) as Spec;
  edit(spec);
  const dir = join(tmp, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "review-api.json"), JSON.stringify(spec));
  await run(process.execPath, [join(root, "node_modules/openapi-typescript/bin/cli.js"), join(dir, "review-api.json"), "-o", join(dir, "review-api.d.ts")]);
  return readFile(join(dir, "review-api.d.ts"), "utf8");
}

interface Failure {
  file: string;
  /** Where in the file the error starts. */
  start: number;
  /** The whole file. */
  text: string;
  /** The source line the error is on. */
  line: string;
  message: string;
}

/** Typechecks the server code as `tsc --noEmit` does, with `generated` in place of the committed types. */
function typecheck(generated: string): Failure[] {
  const config = ts.getParsedCommandLineOfConfigFile(join(root, "tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  })!;
  const host = ts.createCompilerHost(config.options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    fileName === GENERATED.replaceAll("\\", "/")
      ? ts.createSourceFile(fileName, generated, languageVersion, true)
      : read(fileName, languageVersion, ...rest);
  const program = ts.createProgram({
    rootNames: config.fileNames.filter((file) => /\/(server|shared)\/|\/index\.server\.ts$/.test(file) && !file.includes("/node_modules/")),
    options: config.options,
    host,
    oldProgram: previous,
  });
  previous = program;
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    const { file, start = 0 } = diagnostic;
    const text = file?.text ?? "";
    return {
      file: file ? relative(root, file.fileName) : "",
      start,
      text,
      line: text.slice(text.lastIndexOf("\n", start - 1) + 1, text.indexOf("\n", start) === -1 ? undefined : text.indexOf("\n", start)).trim(),
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    };
  });
}

const json = (spec: Spec, path: string, method: string, status: string) =>
  spec.paths[path][method].responses[status].content["application/json"];

/** Moves the item at `from` to `to`, as a rename in the document does. */
function rename(object: Record<string, unknown>, from: string, to: string) {
  expect(object).toHaveProperty([from]);
  object[to] = object[from];
  delete object[from];
}

describe("the committed types", () => {
  it("are what the pinned document generates, and the plugin typechecks against them", async () => {
    const generated = await generate("pinned", () => {});
    expect(generated).toBe(await readFile(GENERATED, "utf8"));
    expect(typecheck(generated).map(({ file, line, message }) => ({ file, line, message }))).toEqual([]);
  }, 240_000);
});

describe("a changed document fails the typecheck where the plugin uses what changed", () => {
  /** `within` names the function the error must be in, by the text its declaration starts with. */
  const cases: Array<{ name: string; edit: (spec: Spec) => void; file: string; line: RegExp; within?: string; notWithin?: string }> = [
    {
      name: "a reply field is renamed (binding check)",
      edit: (spec) => {
        const schema = json(spec, "/api/device/binding", "get", "200").schema;
        rename(schema.properties, "bound", "isBound");
        schema.required = ["isBound"];
      },
      file: "server/review-api.ts",
      line: /reply\.body\.bound/,
    },
    {
      name: "a reply field is retyped (binding check)",
      edit: (spec) => {
        json(spec, "/api/device/binding", "get", "200").schema.properties.bound = { type: "string" };
      },
      file: "server/review-api.ts",
      line: /isFlag\(reply\.body\.bound\)/,
    },
    {
      name: "a reply field is retyped at an address the service's metadata gave (token exchange)",
      edit: (spec) => {
        for (const shape of spec.components.schemas.TokenIssued.anyOf) shape.properties.access_token = { type: "integer" };
      },
      file: "server/pair.ts",
      line: /isText\(t\.access_token\)/,
    },
    {
      name: "a reply field is renamed at an address the service's metadata gave (device authorization)",
      edit: (spec) => {
        for (const shape of spec.components.schemas.DeviceAuthorizationIssued.anyOf) {
          rename(shape.properties, "device_code", "code");
          shape.required = shape.required.map((key: string) => (key === "device_code" ? "code" : key));
        }
      },
      file: "server/pair.ts",
      line: /c\.device_code/,
    },
    {
      name: "a metadata field is renamed",
      edit: (spec) => {
        const schema = spec.components.schemas.AuthorizationServerMetadata;
        rename(schema.properties, "token_endpoint", "token_url");
        schema.required = schema.required.map((key: string) => (key === "token_endpoint" ? "token_url" : key));
      },
      file: "server/pair.ts",
      line: /token_endpoint: token/,
    },
    {
      name: "a path is renamed",
      edit: (spec) => rename(spec.paths, "/api/pair/intent/status", "/api/pair/intent/state"),
      file: "server/pair.ts",
      line: /apiCall\(origin, "POST", PATHS\.pairIntentStatus/,
    },
    {
      name: "a method is changed",
      edit: (spec) => rename(spec.paths["/api/briefings"], "get", "post"),
      file: "server/home.ts",
      line: /reviewUrl\(origin, "GET", PATHS\.briefings\)/,
    },
    {
      name: "a path parameter is renamed",
      edit: (spec) => {
        rename(spec.paths, "/api/briefing/{b}/acceptance", "/api/briefing/{briefing}/acceptance");
        spec.paths["/api/briefing/{briefing}/acceptance"].get.parameters = [
          { name: "briefing", in: "path", required: true, schema: { type: "string" } },
        ];
      },
      file: "server/publish.ts",
      line: /PATHS\.briefingAcceptance/,
    },
    {
      name: "a publish reply field is retyped",
      edit: (spec) => {
        spec.components.schemas.BriefingCreated.properties.shareUrl = { type: "integer" };
      },
      file: "server/publish.ts",
      line: /shareOk\(txn\.origin, shareUrl\)/,
      within: "async function acceptPublish(",
      notWithin: "function acceptRevise(",
    },
    {
      name: "a publish reply field is renamed, while the revise reply keeps it",
      edit: (spec) => {
        const schema = spec.components.schemas.BriefingCreated;
        rename(schema.properties, "shareUrl", "shareLink");
        schema.required = schema.required.map((key: string) => (key === "shareUrl" ? "shareLink" : key));
        expect(JSON.stringify(spec.paths["/api/room/{roomId}/briefing"].post.responses["200"])).toContain('"shareUrl"');
        expect(JSON.stringify(spec.paths["/api/room/{roomId}/briefing"].post.responses["200"])).not.toContain("BriefingCreated");
      },
      file: "server/publish.ts",
      line: /const \{ shareUrl \} = r;/,
      within: "async function acceptPublish(",
      notWithin: "function acceptRevise(",
    },
    {
      name: "a result id is retyped to an integer",
      edit: (spec) => {
        spec.components.schemas.ResultList.properties.results.items.properties.resultId = { type: "integer" };
      },
      file: "server/relay.ts",
      line: /encoded\(summary\.resultId!\)/,
    },
    {
      name: "a result's owner flag is retyped",
      edit: (spec) => {
        spec.components.schemas.ResultList.properties.results.items.properties.owner = { type: "string" };
      },
      file: "server/relay.ts",
      line: /isSet\(summary\.owner\)/,
    },
    {
      name: "a pairing status is retyped",
      edit: (spec) => {
        let found = 0;
        const walk = (node: Spec) => {
          if (!node || typeof node !== "object") return;
          if (node.properties?.status) {
            node.properties.status = { type: "integer" };
            found += 1;
          }
          Object.values(node).forEach(walk);
        };
        walk(json(spec, "/api/pair/intent/status", "post", "200"));
        expect(found).toBeGreaterThan(0);
      },
      file: "server/pair.ts",
      line: /oneOf\(status, /,
    },
    {
      name: "a metadata endpoint is retyped",
      edit: (spec) => {
        spec.components.schemas.AuthorizationServerMetadata.properties.binding_endpoint = { type: "integer" };
      },
      file: "server/pair.ts",
      line: /endpoint\(binding\)/,
    },
    {
      name: "the error sentence of every refusal is renamed",
      edit: (spec) => {
        // Every refusal shape of the document, so no reply of any operation names `error`.
        const renamed = JSON.parse(JSON.stringify(spec).replaceAll('"error"', '"message"')) as Spec;
        for (const key of Object.keys(spec)) spec[key] = renamed[key];
      },
      file: "server/publish.ts",
      line: /errorSentence\(reply\)/,
    },
    {
      name: "the share address path is moved",
      edit: (spec) => rename(spec.paths, "/r/{s}", "/room/{s}"),
      file: "server/relay.ts",
      line: /replyJson\(response, "POST", PATHS\.room\)/,
    },
    {
      name: "a Room reply field is renamed",
      edit: (spec) => {
        const text = JSON.stringify(spec.paths["/r/{s}"].post.responses).replaceAll('"csrfToken"', '"csrf"');
        spec.paths["/r/{s}"].post.responses = JSON.parse(text);
        const entered = spec.components.schemas.RoomEntered;
        spec.components.schemas.RoomEntered = JSON.parse(JSON.stringify(entered).replaceAll('"csrfToken"', '"csrf"'));
      },
      file: "server/relay.ts",
      line: /answer\.csrfToken/,
    },
    {
      name: "a comment's earlierVersion is retyped",
      edit: (spec) => {
        let found = 0;
        const walk = (node: Spec) => {
          if (!node || typeof node !== "object") return;
          if (node.properties?.earlierVersion) {
            node.properties.earlierVersion = { type: "string" };
            found += 1;
          }
          Object.values(node).forEach(walk);
        };
        walk(spec);
        expect(found).toBeGreaterThan(0);
      },
      file: "server/relay.ts",
      line: /sentAsTrue\(annotation\.earlierVersion\)/,
    },
    {
      name: "a listed briefing's shareUrl is retyped",
      edit: (spec) => {
        spec.components.schemas.BriefingList.properties.briefings.items.properties.shareUrl = { type: "integer" };
      },
      file: "server/home.ts",
      line: /isText\(b\.shareUrl\)/,
    },
    {
      name: "a results listing field is renamed",
      edit: (spec) => {
        const item = spec.components.schemas.ResultList.properties.results.items;
        rename(item.properties, "resultId", "id");
        item.required = item.required.map((key: string) => (key === "resultId" ? "id" : key));
      },
      file: "server/relay.ts",
      line: /summary\.resultId/,
    },
  ];

  it.each(cases)("$name", async ({ name, edit, file, line, within, notWithin }) => {
    const generated = await generate(name.replace(/\W+/g, "-"), edit);
    expect(generated).not.toBe(await readFile(GENERATED, "utf8"));
    const failures = typecheck(generated);
    expect(failures.length).toBeGreaterThan(0);
    const at = failures.filter((failure) => failure.file === file && line.test(failure.line));
    expect(at, failures.map((failure) => `${failure.file}: ${failure.line}`).join("\n")).not.toEqual([]);
    /** The function a failure is in: the last of the two declarations that starts before it. */
    const inside = (failure: Failure, declaration: string) => {
      const from = failure.text.indexOf(declaration);
      const next = failure.text.indexOf("\nfunction ", from + 1);
      const nextAsync = failure.text.indexOf("\nasync function ", from + 1);
      const end = Math.min(...[next, nextAsync].filter((index) => index !== -1), failure.text.length);
      return from !== -1 && failure.start > from && failure.start < end;
    };
    if (within) expect(at.some((failure) => inside(failure, within))).toBe(true);
    if (notWithin) expect(failures.some((failure) => failure.file === file && inside(failure, notWithin))).toBe(false);
  }, 240_000);
});

describe("check-api", () => {
  let copy: string;
  beforeAll(async () => {
    copy = join(tmp, "copy");
    for (const entry of ["openapi", "client", "server", "shared", "index.client.tsx", "index.server.ts"]) {
      await cp(join(root, entry), join(copy, entry), { recursive: true });
    }
  });

  /** Runs check-api on the copy; returns its exit code and output. */
  async function checkApi(): Promise<{ code: number; output: string }> {
    try {
      const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/check-api.mjs"), copy]);
      return { code: 0, output: stdout + stderr };
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  }

  it("passes the package as it is", async () => {
    expect(await checkApi()).toEqual({ code: 0, output: "check-api: ok\n" });
  }, 60_000);

  it("fails when the committed types are stale", async () => {
    const file = join(copy, "shared/generated/review-api.d.ts");
    const committed = await readFile(file, "utf8");
    await writeFile(file, committed.replace("bound: boolean;", "bound: string;"));
    const { code, output } = await checkApi();
    await writeFile(file, committed);
    expect(code).toBe(1);
    expect(output).toContain("shared/generated/review-api.d.ts differs from what openapi/review-api.json generates");
  }, 60_000);

  it("fails when the pinned document changed and the types were not regenerated", async () => {
    const file = join(copy, "openapi/review-api.json");
    const spec = JSON.parse(pinned) as Spec;
    rename(spec.paths, "/api/briefings", "/api/shares");
    await writeFile(file, JSON.stringify(spec));
    const { code, output } = await checkApi();
    await writeFile(file, pinned);
    expect(code).toBe(1);
    expect(output).toContain("differs from what openapi/review-api.json generates");
  }, 60_000);

  it.each([
    ["an /api/ path in a template", "server/probe.ts", "export const url = (origin: string) => `${origin}/api/briefings`;\n"],
    ["a /.well-known/ path in a string", "server/probe.ts", 'export const path = "/.well-known/oauth-authorization-server";\n'],
    ["a share address built from an id", "client/probe.ts", "export const link = (origin: string, id: string) => `${origin}/r/${id}`;\n"],
    ["a split on the share prefix", "shared/probe.ts", 'export const id = (link: string) => link.split("/r/")[1];\n'],
  ])("fails on a path written by hand: %s", async (_name, file, source) => {
    await writeFile(join(copy, file), source);
    const { code, output } = await checkApi();
    await rm(join(copy, file));
    expect(code).toBe(1);
    expect(output).toContain(`check-api: ${file}:1: a Review path written by hand`);
  }, 60_000);
});

// check-api refuses a Review route segment (`api`, `.well-known`, `r`) in any text of the code outside
// shared/review-paths.ts, however the text is used; text that is not a route is marked `// check-api: not-a-route`.
// Each case below is written into one copy of the package, the script runs on it once, and each case names the
// lines the script must report in its files: none for a case that passes. The cases under "not found" are routes
// the rule does not find, kept here so that what the rule leaves out is written down. They run in this file,
// after the other test files, because the script spawns the type generator.
interface Case {
  name: string;
  /** The files of the case, by path in the package. */
  files: Record<string, string>;
  /** What the script must report: `file:line` for each. Empty when the case passes. */
  reported: string[];
}

const lines = (...source: string[]) => `${source.join("\n")}\n`;
const MARK = "// check-api: not-a-route";

const pathCases: Case[] = [
  // ---------------------------------------------------------------- refused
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
    name: "a whole address with ../ before the segment",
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
    name: "a template whose segment is a constant",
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
    name: "new URL with a base: the path in a constant, reported where it is written",
    files: {
      "server/p17.ts": lines('const LIST = "api/briefings";', "export const url = (origin: string) => new URL(LIST, origin);"),
    },
    reported: ["server/p17.ts:1"],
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
    reported: ["server/p20.ts:1"],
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
    name: "two paths in one file, each on its own line",
    files: {
      "server/p23.ts": lines("// The paths this file used to spell.", 'export const a = "/api/briefing";', "", "export const b = (origin: string) => `${origin}/r/x`;"),
    },
    reported: ["server/p23.ts:2", "server/p23.ts:4"],
  },
  {
    name: "a path on a later line of a template",
    files: { "server/p25.ts": lines("export const text = (origin: string) => `", "  ${origin}", "  /api/briefings`;") },
    reported: ["server/p25.ts:3"],
  },
  {
    name: "an address with a space in it",
    files: {
      "server/p30.ts": lines(
        'export const a = (origin: string) => new URL("api/briefings?q=a b", origin);',
        'export const b = new Request("https://h/api/briefings?q=a b");',
        "export const c = (origin: string) => fetch(new Request(`${origin}/api/briefings?q=a b`));",
        'export const d = () => Response.redirect("api/briefings?q=a b", 302);',
      ),
    },
    reported: ["server/p30.ts:1", "server/p30.ts:2", "server/p30.ts:3", "server/p30.ts:4"],
  },
  {
    name: "a redirect to a Location with a space in it",
    files: {
      "server/p32.ts": lines("export const moved = () =>", '  new Response(null, { status: 302, headers: { Location: "/r/a b" } });'),
    },
    reported: ["server/p32.ts:2"],
  },
  {
    name: "a Location header named in brackets, and one given by shorthand",
    files: {
      "server/p33.ts": lines(
        'export const a = () => new Response(null, { status: 302, headers: { ["Location"]: "/r/a b" } });',
        'const Location = "/r/a b";',
        "export const b = () => new Response(null, { status: 302, headers: { Location } });",
        'export const c = (headers: Headers) => headers.set("location", "r/a b");',
      ),
    },
    reported: ["server/p33.ts:1", "server/p33.ts:2", "server/p33.ts:4"],
  },
  {
    name: "an assignment to .pathname or .href",
    files: {
      "server/p35.ts": lines("export function point(url: URL, place: { href: string }) {", '  url.pathname = "api/cards";', '  place.href = "r/abc def";', "}"),
    },
    reported: ["server/p35.ts:2", "server/p35.ts:3"],
  },
  {
    name: "a fetch whose path leaves a folder with ../ and has a space in it",
    files: { "server/p38.ts": lines("export const get = (origin: string) => fetch(`${origin}/assets/../api/briefings?q=a b`);") },
    reported: ["server/p38.ts:1"],
  },
  {
    name: "an address given to a helper that fetches it",
    files: {
      "server/p39.ts": lines('const load = (path: string) => fetch(new URL(path, "https://h/"));', 'export const list = () => load("/api/briefings?q=a b");'),
    },
    reported: ["server/p39.ts:2"],
  },
  {
    name: "a literal segment, whatever is around it: a base, eleven choices after it, the end of the text",
    files: {
      "server/p50.ts": lines(
        'export const a = new URL("api/cards", "https://h/assets/");',
        `export const b = (f: boolean[]) => "/api/" + ${Array.from({ length: 11 }, (_, index) => `(f[${index}] ? "a" : "b")`).join(" + ")};`,
        'export const c = "/api";',
        "export const d = (origin: string, id: string) => `${origin}/r` + id;",
      ),
    },
    reported: ["server/p50.ts:1", "server/p50.ts:2", "server/p50.ts:3", "server/p50.ts:4"],
  },
  {
    name: "a segment split across operands: a constant, a piece that is only the name, template parts",
    files: {
      "server/p51.ts": lines(
        'const head = "/ap";',
        'export const a = head + "i/cards";',
        'export const b = (f: boolean) => "/" + "r" + "/" + (f ? "a" : "b");',
        "export const c = (origin: string) => `${origin}/` + \"api\" + `/cards`;",
        'const AREA = "api";',
        "export const d = (origin: string) => `${origin}/${AREA}/cards`;",
      ),
    },
    reported: ["server/p51.ts:2", "server/p51.ts:3", "server/p51.ts:4", "server/p51.ts:6"],
  },
  {
    name: "a split segment in a chain whose last line is marked for another find",
    files: {
      "server/p66.ts": lines(
        'const head = "/ap";',
        "",
        "export const text =",
        '  head + "i/cards" +',
        '  " is where the cards are; " +',
        `  "see /r/example"; ${MARK}`,
      ),
    },
    reported: ["server/p66.ts:4"],
  },
  {
    name: "a template part over several lines: a mark on its first route does not cover a later one",
    files: {
      "server/p67.ts": lines(MARK, "export const text = `See /r/example", "  and then", "  /api/briefings`;"),
    },
    reported: ["server/p67.ts:4"],
  },
  {
    name: "a template part over several lines: a later route spelled with an escape is on its own line",
    files: {
      "server/p68.ts": lines(MARK, "export const text = `see /r/example", "  and then", "  /\\x61pi/cards`;"),
    },
    reported: ["server/p68.ts:4"],
  },
  {
    name: "a template part over several lines: a route that starts on its last line and ends in the next operand",
    files: {
      "server/p69.ts": lines(MARK, "export const text = `see /r/example", "  and then", '  /ap` + "i/cards";'),
    },
    reported: ["server/p69.ts:4"],
  },
  {
    name: "escapes before a route do not move its line: a line continuation, a code point, a split after an escape",
    files: {
      "server/p70.ts": lines(
        MARK,
        'export const a = "see /r/example \\',
        '\\u{1F600} \\x41\\101 /api/cards";',
        MARK,
        "export const b = `see /r/example",
        "  \\u{1F600}\\",
        '  /a` + "pi/cards";',
      ),
    },
    reported: ["server/p70.ts:3", "server/p70.ts:7"],
  },
  {
    name: "a segment anywhere in a path, and in a sentence",
    files: {
      "server/p60.ts": lines(
        'export const a = "v1/api/briefings";',
        'export const b = "https://h/rooms/r/x";',
        'export const c = "Share link: https://review.spacedock.md/r/<id>";',
        'export const d = "/api/briefings lists the shares of this device.";',
        "export const e = (host: string) => `Open https://${host}/r/ links in the panel.`;",
        'export const f = (headers: Headers) => headers.set("content-type", "/api/x y");',
        "export const g = (n: number) => `${n}r/s`;",
      ),
    },
    reported: ["server/p60.ts:1", "server/p60.ts:2", "server/p60.ts:3", "server/p60.ts:4", "server/p60.ts:5", "server/p60.ts:6", "server/p60.ts:7"],
  },
  {
    name: "help text over several lines: each line that holds a segment",
    files: {
      "server/p61.ts": lines(
        "export const help =",
        '  "When you have a share link (" +',
        '  "https://review.spacedock.md/r/...) show it with the card. " +',
        '  "It is not a file path. " +',
        '  "The service lists shares at GET /api/briefings.";',
      ),
    },
    reported: ["server/p61.ts:3", "server/p61.ts:5"],
  },
  {
    name: "text between JSX tags",
    files: { "client/p62.tsx": lines("export const Note = () => <p>Only /r/ links open here.</p>;") },
    reported: ["client/p62.tsx:1"],
  },
  {
    name: "one branch of a choice that follows another folder",
    files: { "server/p64.ts": lines('export const url = (flag: boolean) => new URL("assets" + (flag ? "/api/cards" : "/icons"), "https://h/");') },
    reported: ["server/p64.ts:1"],
  },
  {
    name: "a marker that is too far above, below, or inside a string",
    files: {
      "server/p65.ts": lines(
        MARK,
        "",
        'export const a = "/api/briefings";',
        `export const b = "${MARK} /api/briefings";`,
        'export const c = "/r/abc";',
        MARK,
      ),
    },
    reported: ["server/p65.ts:3", "server/p65.ts:4", "server/p65.ts:5"],
  },

  // ---------------------------------------------------------------- passes with the marker
  {
    name: "marked: help text, on the line and on the line above",
    files: {
      "server/m01.ts": lines(
        `export const a = "Share link: https://review.spacedock.md/r/<id>"; ${MARK}`,
        MARK,
        'export const b = "/api/briefings lists the shares of this device.";',
        "export const help =",
        '  "When you have a share link (" +',
        `  "https://review.spacedock.md/r/...) show it with the card. " + ${MARK}`,
        '  "It is not a file path. " +',
        "  /* check-api: not-a-route */",
        '  "The service lists shares at GET /api/briefings.";',
      ),
    },
    reported: [],
  },
  {
    name: "marked: one branch of a choice that follows another folder",
    files: {
      "server/m03.ts": lines(MARK, 'export const url = (flag: boolean) => new URL("assets" + (flag ? "/api/cards" : "/icons"), "https://h/");'),
    },
    reported: [],
  },
  {
    name: "marked: a path inside another site's folder",
    files: { "server/m04.ts": lines(`export const url = new URL("api/cards", "https://h/assets/"); ${MARK}`) },
    reported: [],
  },
  {
    name: "marked: text between JSX tags",
    files: {
      "client/m05.tsx": lines(
        "export const Note = () => (",
        "  <p>",
        "    {/* check-api: not-a-route */}",
        "    Only /r/ links open here.",
        "  </p>",
        ");",
      ),
    },
    reported: [],
  },

  // ---------------------------------------------------------------- passes
  {
    name: "passes: comments that name a path, after code too",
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
    name: "passes: patterns that recognise a link",
    files: {
      "shared/a03.ts": lines(
        "export const SHARE = /https:\\/\\/[A-Za-z0-9.-]+\\/r\\/[A-Za-z0-9_-]{1,128}/g;",
        "export const isApi = (pathname: string) => /^\\/api\\//.test(pathname);",
        'export const regex = /["/api/]/;',
      ),
    },
    reported: [],
  },
  {
    name: "passes: paths that come from PATHS",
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
    name: "passes: segments that only look like the service's",
    files: {
      "server/a05.ts": lines(
        'export const a = "/pair/intent/";',
        'export const b = "/apiary/list";',
        'export const c = "/rx/1";',
        'export const d = "/my-api/cards";',
        'export const e = "https://review.spacedock.md/pair";',
        'export const f = (origin: string) => new URL("pair/intent", origin);',
        "export const g = (link: string) => new URL(link).pathname;",
        "export const h = (url: string) => fetch(url);",
        'export const i = "/assets/key:api/icon";',
        'export const j = ["api", "r", ".well-known"];',
        'export const k = "for/each or/else";',
        'export const l = "/v1.api/x and /api2/x and /r-x/y";',
        "export function m(u: URL) {",
        '  u.pathname = " api/cards";',
        "}",
      ),
    },
    reported: [],
  },

  // ---------------------------------------------------------------- not found
  {
    name: "not found: a segment that is one of two choices",
    files: {
      "server/n01.ts": lines(
        "export const a = (x: boolean) => fetch('/' + (x ? 'api' : 'r') + '/cards');",
        'export const b = (area?: string) => `/${area || "api"}/cards`;',
      ),
    },
    reported: [],
  },
  {
    name: "not found: a path joined from a list, or made with concat()",
    files: {
      "server/n02.ts": lines('export const a = ["", "api", "briefings"].join("/");', 'export const b = "/ap".concat("i/", "briefings");'),
    },
    reported: [],
  },
  {
    name: "not found: an address only the URL standard reads as the service's: a tab inside, backslashes",
    files: {
      "server/n03.ts": lines(
        'export const a = (origin: string) => new URL("/ap\\ti/cards", origin);',
        'export const b = (origin: string) => new URL("\\\\api\\\\cards", origin);',
      ),
    },
    reported: [],
  },
];

describe("check-api: no Review route segment in the code outside PATHS", () => {
  let copy: string;
  let code = 0;
  let output = "";

  beforeAll(async () => {
    copy = join(tmp, "paths");
    for (const entry of ["openapi", "client", "server", "shared", "index.client.tsx", "index.server.ts"]) {
      await cp(join(root, entry), join(copy, entry), { recursive: true });
    }
    for (const { files } of pathCases) {
      for (const [file, source] of Object.entries(files)) await writeFile(join(copy, file), source);
    }
    try {
      const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/check-api.mjs"), copy]);
      output = stdout + stderr;
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string };
      code = e.code ?? 1;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
  }, 120_000);

  const MESSAGE =
    "a Review path written by hand; use PATHS in shared/review-paths.ts, or mark text that is not a route with `// check-api: not-a-route` on its line or the line above";
  /** The `file:line` of each path the script reported. */
  const reported = () =>
    output
      .split("\n")
      .filter((line) => line.endsWith(`: ${MESSAGE}`))
      .map((line) => /^check-api: (\S+:\d+): /.exec(line)?.[1])
      .filter((at): at is string => at !== undefined);

  it.each(pathCases)("$name", ({ files, reported: expected }) => {
    const mine = reported().filter((at) => Object.keys(files).includes(at.slice(0, at.lastIndexOf(":"))));
    expect(mine).toEqual(expected);
  });

  it("reports nothing else, and fails", () => {
    expect(code).toBe(1);
    expect(output.split("\n").filter(Boolean)).toHaveLength(pathCases.flatMap((c) => c.reported).length);
    expect(reported()).toHaveLength(pathCases.flatMap((c) => c.reported).length);
  });
});
