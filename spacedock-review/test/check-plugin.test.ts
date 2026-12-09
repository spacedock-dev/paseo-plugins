// scripts/check-plugin.mjs fails when the bundle includes a file ESLint's fetch ban does not check, so a
// request cannot ship from a test module or an ignored folder. Runs the script on a temp copy of the package.
// It also holds the import boundary (scripts/import-boundary.mjs): shared and client code never reach server/.
import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isServerModule, partsBelow, serverImports } from "../scripts/import-boundary.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const SHIPPED = ["paseo-plugin.json", "package.json", "tsconfig.json", "assets", "index.client.tsx", "index.server.ts", "client", "server", "shared"];
const PROBE = "export const probe = (url: string) => fetch(url);\n";

let copy: string;
beforeEach(async () => {
  copy = await mkdtemp(join(tmpdir(), "sdr-check-"));
  for (const entry of SHIPPED) await cp(join(root, entry), join(copy, entry), { recursive: true });
  await symlink(join(root, "node_modules"), join(copy, "node_modules"), "dir");
});
afterEach(async () => {
  await rm(copy, { recursive: true, force: true });
});

/** Runs check-plugin on the copy; returns its exit code and output. */
async function checkPlugin(): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/check-plugin.mjs"), copy]);
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** Writes `file` in the copy and re-exports it from the server entry. */
async function shipFromServer(file: string, specifier: string) {
  await mkdir(join(copy, file, ".."), { recursive: true });
  await writeFile(join(copy, file), PROBE);
  await appendFile(join(copy, "index.server.ts"), `export { probe } from "${specifier}";\n`);
}

describe("check-plugin ties the bundle to lint's fetch ban", () => {
  it("passes the package as it is", async () => {
    const { code, output } = await checkPlugin();
    expect(output).toContain("check-plugin: spacedock-review ok");
    expect(code).toBe(0);
  }, 60_000);

  it("fails when an entry bundles a module under test/", async () => {
    await shipFromServer("test/probe.ts", "./test/probe");
    const { code, output } = await checkPlugin();
    expect(code).toBe(1);
    expect(output).toContain("server bundle includes test/probe.ts, which ESLint's fetch ban does not check (it is under test/)");
  }, 60_000);

  it("fails when an entry bundles a module from a folder ESLint ignores", async () => {
    await shipFromServer("dist/probe.ts", "./dist/probe");
    const { code, output } = await checkPlugin();
    expect(code).toBe(1);
    expect(output).toContain("server bundle includes dist/probe.ts, which ESLint's fetch ban does not check (ESLint ignores its folder)");
  }, 60_000);

  it("leaves review.config.ts to lint, which bans its fetch", async () => {
    // Not a tool config file, so the ban lints it; test/redirects.test.ts shows lint reports the fetch.
    await shipFromServer("review.config.ts", "./review.config");
    const { code, output } = await checkPlugin();
    expect(output).not.toContain("review.config.ts, which");
    expect(code).toBe(0);
  }, 60_000);
});

describe("the import boundary: shared and client code never reach server/", () => {
  const REFUSAL = "shared and client code may not import from server/, types included";
  let pkg: string;
  /** Writes files into a small package: server/secret.ts and an empty client entry are always there. */
  async function write(files: Record<string, string>) {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(pkg, file, ".."), { recursive: true });
      await writeFile(join(pkg, file), text);
    }
  }
  beforeEach(async () => {
    pkg = await mkdtemp(join(tmpdir(), "sdr-boundary-"));
    await write({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler" } }),
      "server/secret.ts": "export const secret = 1;\nexport type Secret = number;\n",
      "index.client.tsx": "export {};\n",
      "index.server.ts": 'export * from "./server/secret";\n',
    });
  });
  afterEach(async () => {
    await rm(pkg, { recursive: true, force: true });
  });

  // Each row: one way of referring to a module, written in a shared or client file.
  it.each([
    ["a static import", "shared/a.ts", 'import { secret } from "../server/secret";\nexport const a = secret;\n', "shared/a.ts:1 imports ../server/secret"],
    ["a side-effect import", "client/a.ts", 'import "../server/secret";\n', "client/a.ts:1 imports ../server/secret"],
    [
      "an import split by a comment",
      "shared/a.ts",
      'import { secret } from /* not here */\n  // nor here\n  "../server/secret";\nexport const a = secret;\n',
      "shared/a.ts:3 imports ../server/secret",
    ],
    ["a dynamic import", "client/a.ts", 'export const a = () => import("../server/secret");\n', "client/a.ts:1 imports ../server/secret"],
    ["a dynamic import split by a comment", "client/a.ts", 'export const a = () => import(/* x */ "../server/secret");\n', "client/a.ts:1 imports"],
    ["a named re-export", "shared/a.ts", 'export { secret } from "../server/secret";\n', "shared/a.ts:1 imports ../server/secret"],
    ["a star re-export", "shared/a.ts", 'export * from "../server/secret";\n', "shared/a.ts:1 imports ../server/secret"],
    ["require", "client/a.ts", 'export const a = require("../server/secret");\n', "client/a.ts:1 imports ../server/secret"],
    ["import = require", "client/a.ts", 'import a = require("../server/secret");\nexport { a };\n', "client/a.ts:1 imports ../server/secret"],
    ["import type", "shared/a.ts", 'import type { Secret } from "../server/secret";\nexport type A = Secret;\n', "shared/a.ts:1 imports ../server/secret"],
    ["export type", "shared/a.ts", 'export type { Secret } from "../server/secret";\n', "shared/a.ts:1 imports ../server/secret"],
    ["an import() type", "shared/a.ts", 'export type A = import("../server/secret").Secret;\n', "shared/a.ts:1 imports ../server/secret"],
    ["a triple-slash reference", "shared/a.ts", '/// <reference path="../server/secret.ts" />\nexport {};\n', "shared/a.ts:1 references ../server/secret.ts"],
    ["the server folder itself", "shared/a.ts", 'import "../server";\n', "shared/a.ts:1 imports ../server"],
    ["the server entry", "client/a.ts", 'import "../index.server";\n', "client/a.ts:1 imports ../index.server"],
    ["a file that is not there yet", "shared/a.ts", 'import "../server/later";\n', "shared/a.ts:1 imports ../server/later"],
    ["the client entry", "index.client.tsx", 'import "./server/secret";\n', "index.client.tsx:1 imports ./server/secret"],
  ])("refuses %s", async (_name, file, text, expected) => {
    await write({ [file]: text });
    const problems = serverImports(pkg);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(expected);
    expect(problems[0]).toContain(REFUSAL);
  });

  it.each([
    ["a value import", 'import { secret } from "@srv/secret";\nexport const a = secret;\n'],
    ["a type-only import", 'import type { Secret } from "@srv/secret";\nexport type A = Secret;\n'],
  ])("refuses %s through a tsconfig paths alias", async (_name, text) => {
    await write({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler", paths: { "@srv/*": ["./server/*"] } } }),
      "shared/a.ts": text,
    });
    expect(serverImports(pkg)).toEqual([`shared/a.ts:1 imports @srv/secret: ${REFUSAL}`]);
  });

  it("refuses an alias from a tsconfig the package's tsconfig extends", async () => {
    await write({
      "tsconfig.base.json": JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler", paths: { "@srv/*": ["./server/*"] } } }),
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
      "shared/a.ts": 'import type { Secret } from "@srv/secret";\nexport type A = Secret;\n',
    });
    expect(serverImports(pkg)).toEqual([`shared/a.ts:1 imports @srv/secret: ${REFUSAL}`]);
  });

  it("follows a local module outside shared/ and client/ to the server import behind it", async () => {
    await write({
      "util/types.ts": 'export type { Secret } from "../server/secret";\n',
      "client/a.ts": 'import type { Secret } from "../util/types";\nexport type A = Secret;\n',
    });
    expect(serverImports(pkg)).toEqual([`util/types.ts:1 imports ../server/secret (reached from client/a.ts): ${REFUSAL}`]);
  });

  it("refuses a symlink in shared/ that points into server/", async () => {
    await write({ "shared/a.ts": 'import "./link";\n' });
    await symlink(join(pkg, "server/secret.ts"), join(pkg, "shared/link.ts"));
    expect(serverImports(pkg)).toEqual([`shared/a.ts:1 imports ./link: ${REFUSAL}`]);
  });

  it("allows comments and strings that only mention a server path", async () => {
    await write({
      "shared/a.ts": [
        '// import { secret } from "../server/secret";',
        '/* export * from "../server/secret"; */',
        '/** @see import("../server/secret") */',
        'export const text = "import x from \'../server/secret\'";',
        'export const template = `require("../server/secret")`;',
        'export const call = (load: (path: string) => unknown) => load("../server/secret");',
        "",
      ].join("\n"),
    });
    expect(serverImports(pkg)).toEqual([]);
  });

  it("allows lookalike names: server-tools/, index.serverless.ts, shared/server/", async () => {
    await write({
      "server-tools/tool.ts": "export const tool = 1;\n",
      "index.serverless.ts": "export const less = 1;\n",
      "shared/server/inner.ts": "export const inner = 1;\n",
      "shared/server.ts": "export const named = 1;\n",
      "shared/a.ts": 'import "../server-tools/tool";\nimport "../index.serverless";\nimport "./server/inner";\nimport "./server";\n',
    });
    expect(serverImports(pkg)).toEqual([]);
  });

  it("allows server code to import server code", async () => {
    await write({ "server/other.ts": 'import "./secret";\n', "shared/a.ts": "export const a = 1;\n" });
    expect(serverImports(pkg)).toEqual([]);
  });

  describe("the path comparison", () => {
    it("compares whole path parts with the POSIX separator", () => {
      expect(isServerModule("/repo/plugin", "/repo/plugin/server/a.ts", path.posix)).toBe(true);
      expect(isServerModule("/repo/plugin", "/repo/plugin/index.server.ts", path.posix)).toBe(true);
      expect(isServerModule("/repo/plugin", "/repo/plugin/index.server.tsx", path.posix)).toBe(true);
      expect(isServerModule("/repo/plugin", "/repo/plugin/server-tools/a.ts", path.posix)).toBe(false);
      expect(isServerModule("/repo/plugin", "/repo/plugin/index.serverless.ts", path.posix)).toBe(false);
      expect(isServerModule("/repo/plugin", "/repo/plugin/shared/server/a.ts", path.posix)).toBe(false);
      expect(isServerModule("/repo/plugin", "/repo/plugin/shared/index.server.ts", path.posix)).toBe(false);
      expect(isServerModule("/repo/plugin", "/repo/server/a.ts", path.posix)).toBe(false);
      expect(isServerModule("/repo/plugin", "/repo/plugin", path.posix)).toBe(false);
      // A backslash is an ordinary character in a POSIX file name.
      expect(isServerModule("/repo/plugin", "/repo/plugin/server\\a.ts", path.posix)).toBe(false);
    });

    it("compares whole path parts with the Windows separator", () => {
      const root = "C:\\repo\\plugin";
      expect(isServerModule(root, "C:\\repo\\plugin\\server\\a.ts", path.win32)).toBe(true);
      // TypeScript reports resolved files with forward slashes, on Windows too.
      expect(isServerModule(root, "C:/repo/plugin/server/a.ts", path.win32)).toBe(true);
      expect(isServerModule(root, "c:\\REPO\\plugin\\Server\\a.ts", path.win32)).toBe(true);
      expect(isServerModule(root, "C:\\repo\\plugin\\index.server.ts", path.win32)).toBe(true);
      expect(isServerModule(root, "C:\\repo\\plugin\\server-tools\\a.ts", path.win32)).toBe(false);
      expect(isServerModule(root, "C:\\repo\\plugin\\index.serverless.ts", path.win32)).toBe(false);
      expect(isServerModule(root, "C:\\repo\\plugin\\shared\\server\\a.ts", path.win32)).toBe(false);
      expect(isServerModule(root, "C:\\repo\\server\\a.ts", path.win32)).toBe(false);
      expect(isServerModule(root, "D:\\repo\\plugin\\server\\a.ts", path.win32)).toBe(false);
      expect(isServerModule("\\\\host\\share\\plugin", "\\\\host\\share\\plugin\\server\\a.ts", path.win32)).toBe(true);
      expect(isServerModule("\\\\host\\share\\plugin", "\\\\host\\other\\plugin\\server\\a.ts", path.win32)).toBe(false);
      expect(partsBelow(root, "C:\\repo\\plugin\\client\\ui\\a.tsx", path.win32)).toEqual(["client", "ui", "a.tsx"]);
    });
  });

  describe("in check-plugin", () => {
    it("fails on a type-only import of server/ that the bundles cannot see", async () => {
      await writeFile(join(copy, "shared/probe.ts"), 'import type { X } from /* split */ "../server/relay";\nexport type Y = X;\n');
      const { code, output } = await checkPlugin();
      expect(code).toBe(1);
      expect(output).toContain(`shared/probe.ts:1 imports ../server/relay: ${REFUSAL}`);
    }, 60_000);

    it("passes with a commented import and lookalike names bundled into the client", async () => {
      await mkdir(join(copy, "server-tools"));
      await writeFile(join(copy, "server-tools/tool.ts"), "export const tool = 1;\n");
      await writeFile(join(copy, "index.serverless.ts"), "export const less = 1;\n");
      await writeFile(join(copy, "shared/probe.ts"), '// import { request } from "../server/relay";\nexport * from "../server-tools/tool";\nexport * from "../index.serverless";\n');
      await appendFile(join(copy, "index.client.tsx"), 'export * from "./shared/probe";\n');
      const { code, output } = await checkPlugin();
      expect(output).toContain("check-plugin: spacedock-review ok");
      expect(code).toBe(0);
    }, 60_000);
  });
});
