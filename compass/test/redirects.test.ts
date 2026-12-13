import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

describe("ESLint directs plugin authors to request()", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const MESSAGE = "Use request() in request.ts; plugin requests must refuse HTTP redirects.";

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
    ["bare fetch in index.client.tsx", "index.client.tsx", "export const probe = (url: string) => fetch(url);\n"],
    ["globalThis.fetch in index.server.ts", "index.server.ts", "export const probe = (url: string) => globalThis.fetch(url);\n"],
    ["fetch in index.client.tsx", "index.client.tsx", "export const probe = (url: string) => globalThis.fetch(url);\n"],
    ["fetch in a new top-level folder", "lib/probe.ts", "export const probe = (url: string) => fetch(url);\n"],
    ["fetch in scripts/", "scripts/probe.mjs", "export const probe = (url) => fetch(url);\n"],
    ["fetch in compass.config.ts (not a tool config file)", "compass.config.ts", "export const probe = (url: string) => fetch(url);\n"],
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
});
