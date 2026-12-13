import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discover, Refusal } from "../server/board";
import { Peer } from "../server/request";
import { board } from "./board";

// The registry listing: OVERVIEW.md, the manifest's description and media, and the files npm ships.
// Rules from Paseo's publishing guide and registry REVIEW.md, and Compass's records for the facts.
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const overview = read("OVERVIEW.md");
const manifest = JSON.parse(read("paseo-plugin.json"));
const fixture = JSON.parse(read("test/fixtures/paseo-session-v1.json")) as { body: Record<string, unknown> }[];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const prose = overview.replace(/^#.*$/gm, "");
const headings = [...overview.matchAll(/^#{1,6} (.+)$/gm)].map(([, text]) => text);

function pngSize(file: string) {
  const data = readFileSync(join(root, file));
  return { png: data.subarray(0, 8).equals(PNG), width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

describe("the registry overview", () => {
  it("The reader meets what it does, how it works, setup, trust, network and limits in that order", () => {
    expect(headings).toEqual([
      "Compass",
      "How it works",
      "Setup",
      "Trust and network",
      "What it reads and writes",
      "Paired apps",
      "Limits",
    ]);
    // The opening paragraph, before any section, says what the plugin does.
    const opening = overview.split(/^## /m)[0];
    expect(opening).toMatch(/Explorer/);
    expect(opening).toMatch(/Check progress/);
  });

  it("The reader finds no install command, badge, changelog, license, contributing or em dash", () => {
    expect(overview).not.toMatch(/paseo plugin add|npm install|\bnpm i\b/);
    expect(overview).not.toMatch(/[—–]| -- /);
    expect(overview).not.toMatch(/!\[|shields\.io|badge\.svg/i);
    for (const heading of headings) expect(heading).not.toMatch(/changelog|license|contribut|install/i);
  });

  it("The reader sees headings in sentence case", () => {
    const names = new Set(["Compass", "Paseo", "Claude", "Code", "Codex"]);
    for (const heading of headings) {
      const [first, ...rest] = heading.split(" ");
      expect(first[0]).toBe(first[0].toUpperCase());
      for (const word of rest) if (!names.has(word)) expect(word, heading).toBe(word.toLowerCase());
    }
  });

  it("The reader is told the Paseo version the manifest requires", () => {
    const minimum = /^>=\s*(\d+\.\d+\.\d+)$/.exec(manifest.requirements.paseo)?.[1];
    expect(minimum).toBeTruthy();
    expect(prose).toContain(`Paseo ${minimum} or newer`);
  });

  describe("the stated Compass release", () => {
    afterEach(() => vi.unstubAllEnvs());
    const dirs: string[] = [];
    afterEach(async () => {
      for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
    });

    async function discoverRelease(version: string) {
      const fake = await board();
      fake.answer = () => ({ status: 200, body: { ok: true, port: fake.port, pid: 10, started: 123, version } });
      const home = await mkdtemp(join(tmpdir(), "compass-listing-"));
      dirs.push(home);
      await writeFile(join(home, `compass-${fake.port}.json`), "");
      vi.stubEnv("PASEO_COMPASS_HOME", home);
      const peer = new Peer();
      try {
        return await discover(new AbortController().signal, peer).then(() => "ok", (error: unknown) =>
          error instanceof Refusal ? error.state : String(error));
      } finally {
        peer.destroy();
      }
    }

    it("The reader's stated minimum Compass is the first release the plugin accepts", async () => {
      const minimum = /Compass (\d+\.\d+\.\d+) or newer/.exec(prose)?.[1];
      expect(minimum).toBeTruthy();
      expect(await discoverRelease(minimum!)).toBe("ok");
      // 3.7.1 is the Compass release before the Paseo routes; nothing was tagged between it and 3.8.0.
      expect(await discoverRelease("3.7.1")).toBe("update-compass");
    });
  });

  it("The reader learns the plugin itself contacts only the board on 127.0.0.1", () => {
    expect(prose).toMatch(/only[^.]*127\.0\.0\.1|127\.0\.0\.1[^.]*only/);
  });

  it("The reader learns where a progress check sends data, matching Compass's own disclosure", () => {
    const routes = fixture.map(({ body }) => body.reading_route as { destination?: string; disclosure_parts?: string[] } | null)
      .filter(route => route?.destination);
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(prose).toContain(route!.destination);
      if (route!.disclosure_parts?.some(part => part.startsWith("GitHub or GitLab"))) {
        expect(prose).toMatch(/GitHub or GitLab/);
        expect(prose).toMatch(/\bgh\b[^.]*\bglab\b/);
      }
    }
  });

  it("The reader is told plugins are trusted code without a sandbox", () => {
    expect(prose).toMatch(/trusted[^.]*no sandbox|no sandbox[^.]*trusted|unsandboxed/i);
  });

  it("The reader recognises each control the overview names in the panel itself", () => {
    const client = ["client/Panel.tsx", "client/Check.tsx", "client/Details.tsx", "client/Setup.tsx"].map(read).join("\n");
    for (const label of ["Check progress", "Cancel", "Edit goal", "What is sent", "Show technical details", "Steer back",
      "Put in composer", "Copy"]) {
      expect(prose, label).toContain(label);
      expect(client, label).toContain(label);
    }
  });
});

describe("the registry card", () => {
  it("The reader reads a one-sentence description of what the plugin does now", () => {
    expect(manifest.description).toMatch(/^[A-Z][^.!?]*\.$/);
    expect(manifest.description).not.toMatch(/connection status/i);
    expect(manifest.description).toMatch(/Explorer/);
    expect(manifest.description).toMatch(/badge/i);
  });

  it("The listing adds no version and changes only the listing fields", () => {
    expect(Object.keys(manifest).sort()).toEqual(["description", "icon", "id", "media", "name", "requirements"]);
  });

  it("The reader sees English screenshots shipped in the package, the panel on desktop dark first", async () => {
    expect(Array.isArray(manifest.media)).toBe(true);
    expect(manifest.media.length).toBeGreaterThanOrEqual(3);
    const { stdout } = await promisify(execFile)("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root });
    const shipped = new Set(JSON.parse(stdout)[0].files.map((file: { path: string }) => file.path));
    for (const path of manifest.media as string[]) {
      expect(path).toMatch(/^assets\/media\/[a-z0-9-]+\.png$/);
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(pngSize(path).png, path).toBe(true);
      expect(shipped.has(path), path).toBe(true);
    }
    expect(shipped.has(manifest.icon)).toBe(true);
    // The card thumbnail: the Explorer panel at the desktop reference width, dark theme.
    const [thumbnail] = manifest.media as string[];
    expect(thumbnail).toMatch(/panel.*dark/);
    expect(pngSize(thumbnail).width).toBe(392);
    // A setup state and the workspace badge are among the screenshots.
    expect(manifest.media.some((path: string) => /setup/.test(path))).toBe(true);
    expect(manifest.media.some((path: string) => /badge/.test(path))).toBe(true);
  }, 60_000);
});
