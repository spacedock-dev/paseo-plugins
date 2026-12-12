import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { openApp, placeholder } from "./app.mjs";
import { withDaemon } from "./daemon.mjs";

const sizes = [
  { size: "desktop", width: 1500, height: 950 },
  { size: "narrow", width: 1240, height: 950 },
  { size: "phone", width: 390, height: 844 },
];

export function captures(state) {
  if (state !== "placeholder") throw new Error("Usage: node shots.mjs placeholder");
  return ["dark", "light"].flatMap((theme) => sizes.map((viewport) => ({
    ...viewport, theme, file: `${state}-${theme}-${viewport.size}.png`,
  })));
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
    await withDaemon(work, signal, async (host) => {
      const browser = await chromium.launch({
        args: ["--disable-features=LocalNetworkAccessChecks"],
        handleSIGINT: false, handleSIGTERM: false,
      });
      const cancel = () => browser.close().catch(() => {});
      signal.addEventListener("abort", cancel);
      try {
        for (const shot of shots) {
          signal.throwIfAborted();
          console.log("Capturing", shot.file);
          const page = await openApp(browser, host, shot);
          const clip = await placeholder(page, shot);
          await page.screenshot({ path: join(work, shot.file), clip });
          await page.context().close();
        }
      } finally {
        signal.removeEventListener("abort", cancel);
        await browser.close();
      }
    });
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
