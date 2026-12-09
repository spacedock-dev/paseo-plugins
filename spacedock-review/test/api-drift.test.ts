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
