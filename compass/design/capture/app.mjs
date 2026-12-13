import { fileURLToPath } from "node:url";

export async function isolate(ctx, host) {
  await ctx.routeWebSocket(/.*/, (ws) =>
    new URL(ws.url()).origin === `ws://${host}` ? ws.connectToServer() : ws.close());
  await ctx.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== `http://${host}`) return route.abort();
    // Chromium follows redirects without invoking the route handler again.
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.status() >= 300 && response.status() < 400) return route.abort();
    return route.fulfill({ response });
  });
}

export async function openApp(browser, host, { width, height, theme }) {
  const ctx = await browser.newContext({ viewport: { width: Math.max(width, 1240), height }, colorScheme: theme, serviceWorkers: "block" });
  await isolate(ctx, host);
  const p = await ctx.newPage();
  await p.addInitScript((theme) => {
    globalThis.localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme }));
  }, theme);
  // Use the bundled index before the daemon injects an initial connection.
  const index = fileURLToPath(new URL("./node_modules/@getpaseo/server/dist/server/web-ui/index.html", import.meta.url));
  await p.route(`http://${host}/`, (route) => route.fulfill({ path: index }));
  await p.goto(`http://${host}/`);
  await connect(p, host);
  return p;
}

export function connected(url) {
  return (url.pathname === "/new" && Boolean(url.searchParams.get("serverId"))) ||
    /^\/h\/[^/]+\//.test(url.pathname);
}

async function connect(p, host) {
  const [address, port] = host.split(":");
  await p.getByText("Direct connection", { exact: true }).click();
  await p.getByRole("textbox", { name: "Host" }).fill(address);
  await p.getByRole("textbox", { name: "Port" }).fill(port);
  await p.getByRole("button", { name: "Connect", exact: true }).click();
  await p.waitForURL(connected);
}

export function panelClip({ size, width, height, desktopWidth = 520 }, panel) {
  const expected = { desktop: desktopWidth, narrow: 320, phone: width }[size];
  if (panel !== expected) throw new Error(`Expected Explorer at ${expected}px, got ${panel}px`);
  return { x: width - panel, y: 0, width: panel, height };
}

export async function openPanel(p, shot) {
  const button = (name) => p.getByRole("button", { name, exact: true });
  const consent = p.getByRole("dialog").filter({ hasText: "(compass)" });
  await consent.getByRole("button", { name: "Allow", exact: true }).click();
  await button("Demo").click();
  await button("Open Explorer sidebar").waitFor();
  // Select the workspace before switching to the phone layout, which hides the sidebar.
  if (shot.size === "phone") {
    await p.setViewportSize({ width: shot.width, height: shot.height });
    await button("Open menu").waitFor();
  }
  await button("Open Explorer sidebar").click();
  await button("Browse workspace files").waitFor();
  await button("New tab").last().click();
  await p.getByText("Compass", { exact: true }).click();
  const panel = shot.state === "placeholder"
    ? p.getByText("Compass is not connected yet.", { exact: true }).locator("..")
    : p.getByTestId("compass-panel");
  await panel.waitFor();
  if (shot.size === "desktop") {
    const { x } = await panel.boundingBox();
    await p.mouse.move(x, 400);
    await p.mouse.down();
    await p.mouse.move(shot.width - (shot.desktopWidth ?? 520), 400, { steps: 20 });
    await p.mouse.up();
  }
  await p.mouse.move(0, 0);
  await p.waitForTimeout(600);
  return panelClip(shot, (await panel.boundingBox()).width);
}
