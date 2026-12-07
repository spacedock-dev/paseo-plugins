// scripts/check-plugin.mjs fails when the bundle includes a file ESLint's fetch ban does not check, so a
// request cannot ship from a test module or an ignored folder. Runs the script on a temp copy of the package.
import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
