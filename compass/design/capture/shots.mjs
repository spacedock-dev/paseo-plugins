import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

async function main(state) {
  const shots = captures(state);
  const work = mkdtempSync(join(tmpdir(), "compass-capture-"));
  const out = fileURLToPath(new URL("./shots/", import.meta.url));
  try {
    await withDaemon(work, async (host) => {
      const browser = await chromium.launch({
        args: ["--disable-features=LocalNetworkAccessChecks"],
      });
      try {
        for (const shot of shots) {
          console.log("Capturing", shot.file);
          const page = await openApp(browser, host, shot);
          const clip = await placeholder(page, shot);
          await page.screenshot({ path: join(work, shot.file), clip });
          await page.context().close();
        }
      } finally {
        await browser.close();
      }
    });
    // Only publish after every capture succeeded.
    mkdirSync(out, { recursive: true });
    for (const { file } of shots) copyFileSync(join(work, file), join(out, file));
    console.log("Saved", shots.length, "images in", out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main(process.argv[2]);
