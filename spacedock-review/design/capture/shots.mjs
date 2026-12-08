// Usage: SCHEME=light|dark WIDTH=narrow|wide OUT=dir node shots.mjs
import { openApp, settle } from "./app.mjs";
import { installDemo } from "./demo.mjs";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const scheme = process.env.SCHEME, width = process.env.WIDTH, out = process.env.OUT;
fs.mkdirSync(out, { recursive: true });
const vw = width === "wide" ? 2400 : 1240;
const agentUrl = process.env.PASEO_AGENT_URL;
if (!agentUrl) throw new Error("Set PASEO_AGENT_URL to an agent page whose chat holds a Spacedock Review card.");
const { b, p } = await openApp({ width: vw, height: 1000, colorScheme: scheme });
await installDemo(b);
await p.addInitScript((theme) => {
  const k = "@paseo:app-settings"; const s = JSON.parse(localStorage.getItem(k) || "{}"); s.theme = theme; localStorage.setItem(k, JSON.stringify(s));
}, scheme);
// Every plugin RPC is answered with demo data (demo.mjs); only the plugin's own UI is captured.
// A fresh profile learns the host on its first load; only then does an agent link open.
await p.goto(new URL(agentUrl).origin); await p.waitForTimeout(8000); await settle(p);
await p.goto(agentUrl); await p.waitForTimeout(9000); await settle(p);
// Every run writes all four screens or fails naming the one it could not take, so ok never covers a
// missing or stale image. Screens go to a fresh temporary folder and replace the ones in OUT only
// after all four were written, so a failed run leaves OUT as it was.
const SCREENS = ["card", "review", "comment", "home"];
const file = (screen) => `${screen}-${scheme}-${width}.png`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "review-shots-"));
const name = (screen) => path.join(tmp, file(screen));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const written = new Set();
const missing = (screen, what) => { throw new Error(`${screen} screen (${scheme} ${width}) not captured: ${what}`); };
const shot = async (screen, clip) => { await p.screenshot({ path: name(screen), clip }); written.add(screen); };
const card = p.locator('[aria-label="Open in panel"]:visible').last();
// An agent whose workspace was archived opens on "Workspace archived" with no chat, so no card.
try { await card.waitFor({ timeout: 30000 }); } catch {
  const archived = await p.getByText("Workspace archived").count();
  throw new Error(archived
    ? `${agentUrl} is in an archived workspace. Restore it, or use another agent whose chat holds a Spacedock Review card.`
    : `No Spacedock Review card at ${agentUrl}. Use an agent whose chat holds one (any agent that called spacedock_review_show).`);
}
await card.scrollIntoViewIfNeeded(); await p.waitForTimeout(600);
// The card alone: walk up from its button to the card's bordered box.
const cardBox = await card.evaluate((el) => {
  for (let n = el; n; n = n.parentElement) {
    if (getComputedStyle(n).borderLeftWidth === "3px") { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }
  }
  return null;
});
if (!cardBox) missing("card", "no bordered card box around Open in panel");
await shot("card", { x: cardBox.x - 12, y: cardBox.y - 12, width: cardBox.width + 24, height: cardBox.height + 24 });
await card.click(); await p.waitForTimeout(11000); await settle(p);
const panelClip = async (screen) => {
  const back = await p.locator('[aria-label="Back"]:visible').last().boundingBox().catch(() => null);
  if (!back) missing(screen, "no panel Back button");
  const x = Math.max(0, back.x - 8);
  return { x, y: back.y - 10, width: vw - x, height: 1000 - (back.y - 10) };
};
await shot("review", await panelClip("review"));
// A passage with comments: "1 comment on this passage" or "N comments on this passage" (the leading space
// leaves out an empty passage's "Comment on this passage").
const g = p.locator('[aria-label$=" comment on this passage"]:visible, [aria-label$=" comments on this passage"]:visible').first();
if (!(await g.count())) missing("comment", "no passage comment control");
await g.click(); await p.waitForTimeout(1500); await shot("comment", await panelClip("comment"));
await p.locator('[aria-label="Cancel"]:visible').last().click().catch(() => {});
await p.locator('[aria-label="Reviews home"]:visible').last().click(); await p.waitForTimeout(5000);
await shot("home", await panelClip("home"));
await b.close();
const absent = SCREENS.filter((screen) => !written.has(screen) || !fs.existsSync(name(screen)));
if (absent.length) throw new Error(`not captured (${scheme} ${width}): ${absent.join(", ")}`);
for (const screen of SCREENS) fs.copyFileSync(name(screen), path.join(out, file(screen)));
console.log("ok", scheme, width);
