// A fresh browser profile each run, so the chat timeline comes over the WebSocket where demo.mjs
// can rewrite it, and nothing cached from a real session shows.
// Opens the daemon's bundled Paseo web app at the daemon's own origin, so its WebSocket is allowed.
import { chromium } from "playwright"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const root = process.env.HOME + "/.local/lib/node_modules/@getpaseo/cli/node_modules/@getpaseo/server/dist/server/web-ui";
const types = { ".js":"text/javascript", ".html":"text/html", ".css":"text/css", ".json":"application/json", ".png":"image/png", ".ttf":"font/ttf", ".svg":"image/svg+xml", ".wasm":"application/wasm", ".ico":"image/x-icon" };
export async function openApp({ width = 1500, height = 950, colorScheme = "dark" } = {}) {
  const ctx = await chromium.launchPersistentContext(process.env.PW_PROFILE ?? fs.mkdtempSync(path.join(os.tmpdir(), "review-capture-")), { viewport: { width, height }, colorScheme, args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights"] }); const b = ctx;
  await ctx.route(/^http:\/\/localhost:6767\/(?!ws|api|rpc)/, async (route) => {
    const u = new URL(route.request().url()); let p = path.join(root, decodeURIComponent(u.pathname));
    if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(root, "index.html");
    await route.fulfill({ status: 200, contentType: types[path.extname(p)] ?? "application/octet-stream", body: fs.readFileSync(p) });
  });
  const p = await ctx.newPage(); p.on("console", m => { if (m.type() === "error") console.log("console:", m.text().slice(0, 1500)); });
  return { b, p };
}
export async function settle(p) {
  for (let i = 0; i < 15; i++) {
    if (!(await p.getByText("Allow plugin in this app?").count())) return;
    const mine = await p.getByText("(spacedock-review)").count();
    const btn = p.getByRole("button", { name: mine ? "Allow" : "Don't allow", exact: true }).first();
    try { await btn.click({ timeout: 3000 }); } catch { await p.keyboard.press("Escape"); }
    await p.waitForTimeout(800);
  }
}
