import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const client = "index.client.tsx";
const server = "index.server.ts";
const manifest = "paseo-plugin.json";
const boundary = "shared and client code may not import from server/, types included";

it("The reader gets the offline capture tests on every Compass CI run", async () => {
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  expect(scripts.ci.split(" && ")).toContain("node --test design/capture/capture.test.mjs");
});

describe("the Compass package check", { timeout: 60_000 }, () => {
  let dir: string;
  let copy: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "compass-check-"));
    copy = join(dir, "compass");
    for (const file of [manifest, "package.json", "tsconfig.json", "assets", client, server, "client", "server", "shared",
      "node_modules/@getpaseo/plugin/package.json"]) {
      await cp(join(root, file), join(copy, file), { recursive: true });
    }
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function write(file: string, text: string) {
    await mkdir(join(copy, file, ".."), { recursive: true });
    await writeFile(join(copy, file), text);
  }

  async function patch(file: string, changes: object) {
    const original = JSON.parse(await readFile(join(copy, file), "utf8"));
    await write(file, JSON.stringify({ ...original, ...changes }));
  }

  const check = () => run(process.execPath, [join(root, "scripts/check-plugin.mjs"), copy]);

  async function refuses(...errors: string[]) {
    const result = check();
    for (const error of errors) {
      await expect(result).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(error) });
    }
  }

  it("The reader installs the real npm archive without examples or tests", async () => {
    const { stdout } = await run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", dir], { cwd: root });
    const paths = JSON.parse(stdout)[0].files.map((file: { path: string }) => file.path);
    expect(paths).toContain("client/data.tsx");
    expect(paths).not.toContainEqual(expect.stringMatching(/^(design|test)\//));
    const result = await run(process.execPath, [join(root, "scripts/check-plugin.mjs")]);
    expect(result.stdout).toContain("check-plugin: compass ok");
  });

  it("The reader gets a package error if npm includes design or test files", async () => {
    const pkg = JSON.parse(await readFile(join(copy, "package.json"), "utf8"));
    await patch("package.json", { files: [...pkg.files, "design/", "test/"] });
    await write("design/example.ts", "export {};");
    await write("test/example.ts", "export {};");
    await refuses("archive includes design/example.ts", "archive includes test/example.ts");
  });

  it("The reader gets a package error for a renamed selector or synthetic data in the client", async () => {
    await cp(join(root, "design/data.tsx"), join(copy, "client/selector.tsx"));
    await cp(join(root, "design/states.ts"), join(copy, "client/replies.ts"));
    await write("client/partial.json", JSON.stringify({ title: "Build the address form" }));
    await write("client/other.json", JSON.stringify({ title: "Polish checkout copy" }));
    await refuses("archive includes demo content in client/other.json", "archive includes demo content in client/selector.tsx",
      "archive includes demo content in client/replies.ts", "archive includes demo content in client/partial.json");
  });

  it("reports invalid listing fields", async () => {
    await patch(manifest, { id: "Bad ID", name: " ", description: "123", icon: "icon.svg", requirements: { paseo: "latest" } });
    await refuses("id must be lowercase", "name must be a non-empty string", "description must be a sentence",
      "icon must be a .png path", "requirements.paseo must be a version range");
  });

  it("reports the wrong package name, unsupported minimum and missing icon", async () => {
    await patch(manifest, { id: "other", requirements: { paseo: ">=999.0.0" }, icon: "absent.png" });
    await refuses("id other differs from package.json name", "is newer than @getpaseo/plugin", "icon absent.png does not exist");
  });

  it("reports a corrupt icon", async () => {
    await write("assets/icon.png", "invalid");
    await refuses("icon assets/icon.png is not a PNG file");
  });

  it("reports omitted runtime files", async () => {
    await patch("package.json", { files: [] });
    await refuses("files must include assets/icon.png", "files does not ship index.client.tsx",
      "files does not ship index.server.ts", "files does not ship server/");
  });

  it("reports missing entries", async () => {
    await rm(join(copy, client));
    await rm(join(copy, server));
    await refuses("no index.client.ts(x) or index.server.ts(x) entry");
  });

  it("reports bundle errors", async () => {
    await appendFile(join(copy, server), 'export * from "./missing";\n');
    await refuses('server bundle: index.server.ts:', 'Could not resolve "./missing"');
  });

  it("reports bundle imports unavailable to each entry", async () => {
    await write("node_modules/probe/index.js", "export const probe = 1;");
    await appendFile(join(copy, client), 'export * from "node:os"; export * from "probe"; export * from "./server/request";\n');
    await appendFile(join(copy, server), 'export * from "./index.client";\n');
    await refuses("client bundle imports node:os", "client bundle inlines a dependency: node_modules/probe/",
      "client bundle includes server code: server/request.ts", "server bundle includes client code: index.client.tsx");
  });

  it("reports bundled inputs outside the fetch ban", async () => {
    for (const file of ["../outside.ts", "dist/probe.ts", "test/probe.ts", "vitest.config.mts", "probe.jsx"]) {
      await write(file, 'fetch("http://example.invalid");');
      await appendFile(join(copy, server), `import "./${file}";\n`);
    }
    await refuses("it is outside the package", "ESLint ignores its folder", "it is under test/",
      "it is a tool config file", "it is not a source file the ban lints");
  });

  it("reports type-only imports from the client entry and through an intermediary", async () => {
    await appendFile(join(copy, client), 'export type { request } from "./server/request";\n');
    await patch("package.json", { files: ["assets", client, server, "server/", "client/", "util/"] });
    await write("client/a.ts", 'export type { request } from "../util/types";');
    await write("util/types.ts", 'export type { request } from "../server/request";');
    await refuses(`imports ./server/request: ${boundary}`,
      `util/types.ts:1 imports ../server/request (reached from client/a.ts): ${boundary}`);
  });

  it("reports shared references and dynamic client imports", async () => {
    await patch("package.json", { files: ["assets", client, server, "server/", "client/", "shared/"] });
    await write("server/types.d.ts", "declare type Secret = string;");
    await write("shared/a.ts", '/// <reference types="../server/types" />\n/// <reference path="../server/request.ts" />\n');
    await write("client/a.ts", "export const load = (name: string) => import(name);");
    await refuses(`shared/a.ts:1 references ../server/types: ${boundary}`,
      `shared/a.ts:2 references ../server/request.ts: ${boundary}`, "client/a.ts:1 calls import() with a path");
  });
});

it("The reader sees the live goal and progress features in the plugin description", async () => {
  expect(JSON.parse(await readFile(join(root, manifest), "utf8")).description).toMatch(/goal.*check progress/i);
});
