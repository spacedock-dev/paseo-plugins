import { execFile } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { openApp } from "./app.mjs";
import { environment, withDaemon } from "./daemon.mjs";
import { checkOutput, publish } from "./publish.mjs";

const plugin = fileURLToPath(new URL("../../", import.meta.url));
const cli = fileURLToPath(new URL("./node_modules/.bin/paseo", import.meta.url));
const execute = promisify(execFile);

// Demo workspaces as in the approved image, plus one with only answers that rank nothing.
// Each session copies the pinned board answer for a stored Claude check.
const fixture = JSON.parse(readFileSync(join(plugin, "test/fixtures/paseo-session-v1.json"), "utf8"));
const stored = fixture[3].body.checks[0];
const level = (value) => ({ level: value });
const outOfDate = { level: null, absence: "work", out_of_date: true };
const cantTell = { level: null, absence: "cant-tell" };
const unchecked = { checked: false, checked_at: null, level: null, absence: "not-checked" };
export const demo = [
  { project: "storefront", title: "checkout-redesign", sessions: [level("high"), level("none_or_low")] },
  { project: "storefront", title: "search-filters", sessions: [level("none_or_low"), unchecked] },
  { project: "billing-service", title: "invoice-retries", sessions: [outOfDate, level("none_or_low")] },
  { project: "billing-service", title: "docs-refresh", sessions: [cantTell, unchecked] },
];

export function demoChecks(ids) {
  return demo.flatMap(({ title, sessions }) => sessions.map((answer, i) => {
    // The plugin server drops the board's session key before the client sees it.
    const check = { ...stored, ...answer };
    delete check.session;
    delete check.sid;
    return { agentId: `${title}-${i}`, workspaceId: ids[title], ...check };
  }));
}

// The capture copy's client entry feeds demo answers to the shipped badge.
export function demoEntry(checks) {
  return `import type { PluginClientContribution } from "@getpaseo/plugin/client";
import { addCompassBadge } from "./client/Badge";

const checks = ${JSON.stringify(checks)};
const contribute: PluginClientContribution = (client) =>
  addCompassBadge(client, async () => ({ state: "badges" as const, checks }));
export default contribute;
`;
}

function stage(work) {
  const copy = join(work, "compass");
  mkdirSync(copy);
  for (const path of ["paseo-plugin.json", "package.json", "assets", "index.server.ts", "client", "server", "shared"]) {
    cpSync(join(plugin, path), join(copy, path), {
      recursive: true,
      filter(source) {
        if (lstatSync(source).isSymbolicLink()) throw new Error(`Refusing linked plugin path: ${source}`);
        return true;
      },
    });
  }
  writeFileSync(join(copy, "index.client.tsx"), demoEntry([]));
  return copy;
}

const files = ["badge-dark.png", "badge-light.png"];

async function main() {
  const out = fileURLToPath(new URL("./shots", import.meta.url));
  checkOutput(out, files);
  const work = mkdtempSync(join(tmpdir(), "compass-badge-"));
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  process.on("SIGINT", () => controller.abort());
  try {
    const source = stage(work);
    const env = environment(work);
    const paseo = (...args) => execute(cli, [...args, "--home", env.PASEO_HOME], { env, cwd: work, signal });
    await withDaemon(work, signal, async (host) => {
      const ids = {};
      for (const { project, title } of demo) {
        const path = join(work, project);
        mkdirSync(path, { recursive: true });
        const { stdout } = await paseo("workspace", "create", "--isolation", "local", "--path", path, "--title", title, "--json");
        ids[title] = JSON.parse(stdout).workspaceId;
      }
      writeFileSync(join(source, "index.client.tsx"), demoEntry(demoChecks(ids)));
      await paseo("plugin", "reload", "compass", "--json");
      const browser = await chromium.launch({ args: ["--disable-features=LocalNetworkAccessChecks"] });
      try {
        for (const theme of ["dark", "light"]) {
          const page = await openApp(browser, host, { width: 1240, height: 900, theme });
          const consent = page.getByRole("dialog").filter({ hasText: "(compass)" });
          await consent.getByRole("button", { name: "Allow", exact: true }).click();
          await page.getByLabel("Compass: Off course").first().waitFor();
          await page.getByLabel("Compass: Out of date").first().waitFor();
          await page.mouse.move(600, 600);
          await page.waitForTimeout(600);
          await page.screenshot({ path: join(work, `badge-${theme}.png`), clip: { x: 0, y: 0, width: 320, height: 900 } });
          await page.context().close();
        }
      } finally {
        await browser.close();
      }
    }, source);
    signal.throwIfAborted();
    publish(files, work, out);
    console.log("Saved the badge captures in", out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
