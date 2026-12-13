import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { openApp, openPanel } from "./app.mjs";
import { states } from "../states.ts";
import { stagePlugin, withDaemon } from "./daemon.mjs";

const sizes = [
  { size: "desktop", width: 1500, height: 950 },
  { size: "narrow", width: 1240, height: 950 },
  { size: "phone", width: 390, height: 844 },
];

export function captures(state) {
  const ids = state === "all" ? Object.keys(states) : [state];
  if (state !== "placeholder" && state !== "all" && !Object.hasOwn(states, state)) {
    throw new Error("Usage: node shots.mjs placeholder|<state>|all");
  }
  return ["dark", "light"].flatMap(theme => sizes.flatMap(viewport => ids.map(id => ({
    ...viewport, theme, state: id, file: `${id}-${theme}-${viewport.size}.png`,
    ...(id === "placeholder" ? {} : { height: viewport.size === "phone" ? 900 : 1654, desktopWidth: 392 }),
  }))));
}

function publish(shots, work, out) {
  mkdirSync(out, { recursive: true });
  if (!lstatSync(out).isDirectory()) throw new Error(`Unsafe output directory: ${out}`);
  // Validate the entire set before replacing anything. Rename never follows a file link.
  const stage = mkdtempSync(join(out, ".stage-"));
  try {
    for (const { file } of shots) {
      const target = lstatSync(join(out, file), { throwIfNoEntry: false });
      if (target && !target.isFile()) throw new Error(`Unsafe output file: ${file}`);
      copyFileSync(join(work, file), join(stage, file));
    }
    for (const { file } of shots) renameSync(join(stage, file), join(out, file));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

async function showExample(page, id) {
  const picker = page.getByTestId("example-picker");
  await picker.fill(id);
  await picker.blur();
  const example = page.getByTestId(`example-${id}`);
  await example.waitFor();
  // The reference centers the newly opened disclosure or composer note.
  const focus = {
    privacy: "What is sent", "multiple-boards": "Show technical details",
    composer: "In the composer below.", sent: "Sent. Give",
  }[id];
  if (focus) {
    const target = example.getByText(focus).locator("..");
    const card = id === "privacy" || id === "multiple-boards" ? target.locator("..") : target;
    await card.evaluate(node => node.scrollIntoView({ block: "center" }));
  }
}

async function main(state) {
  const shots = captures(state);
  const work = mkdtempSync(join(tmpdir(), "compass-capture-"));
  const out = fileURLToPath(new URL("./shots", import.meta.url));
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const source = state === "placeholder" ? undefined : stagePlugin(work);
    await withDaemon(work, signal, async (host) => {
      const browser = await chromium.launch({
        args: ["--disable-features=LocalNetworkAccessChecks"],
        handleSIGINT: false, handleSIGTERM: false,
      });
      const cancel = () => browser.close().catch(() => {});
      signal.addEventListener("abort", cancel);
      try {
        let page, clip;
        for (const [index, shot] of shots.entries()) {
          signal.throwIfAborted();
          console.log("Capturing", shot.file);
          const previous = shots[index - 1];
          if (previous?.theme !== shot.theme || previous.size !== shot.size) {
            await page?.context().close();
            page = await openApp(browser, host, shot);
            clip = await openPanel(page, shot);
          }
          if (source) await showExample(page, shot.state);
          await page.screenshot({ path: join(work, shot.file), clip });
        }
        await page.context().close();
      } finally {
        signal.removeEventListener("abort", cancel);
        await browser.close();
      }
    }, source);
    signal.throwIfAborted();
    publish(shots, work, out);
    console.log("Saved", shots.length, "images in", out);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main(process.argv[2]);
