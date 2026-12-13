import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { worst, type Checks } from "../client/badges";
import { CompassPanel } from "../client/data";
import { discover, Refusal } from "../server/board";
import { Peer } from "../server/request";
import { panel as panelSchema, type Panel, type PanelEvent } from "../shared/compass";
import { board } from "./board";

// The registry listing: OVERVIEW.md, the manifest's description and media, and the files npm ships.
// Rules from Paseo's publishing guide and registry REVIEW.md, and Compass's records for the facts.
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const overview = read("OVERVIEW.md");
const manifest = JSON.parse(read("paseo-plugin.json"));
const fixture = JSON.parse(read("test/fixtures/paseo-session-v1.json")) as { body: Record<string, unknown> }[];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const prose = overview.replace(/^#.*$/gm, "").replace(/\s+/g, " ");
const sentences = prose.split(/(?<=\.) /);
const headings = [...overview.matchAll(/^#{1,6} (.+)$/gm)].map(([, text]) => text);
const sentence = (pattern: RegExp) => sentences.filter(text => pattern.test(text));

// The first Compass release the plugin accepts. 3.8.0 had the routes but answered new
// Claude Code sessions as ambiguous on a long history; 3.8.1 fixed it. Pinned here, not
// read from the overview.
const FIRST_COMPASS = "3.8.1";
const LAST_INCOMPATIBLE_COMPASS = "3.8.0";

// Every destination Compass 3.8.1's resolver can name for a check
// (compass_runtime/reading_route.py: VENDORS and _CLAUDE_CLOUDS; SECURITY.md, reading).
// A configured ANTHROPIC_BASE_URL is named by its host, and anything else is unnamed.
const NAMED_DESTINATIONS = ["Anthropic", "OpenAI", "Amazon Bedrock", "Google Vertex AI"];

// The reviewed images, by content. A recapture must be looked at and these updated with it.
const MEDIA = {
  "assets/media/panel-off-course-desktop-dark.png":
    "2542cade8f4d971405899b503545e9ecebcaf28a7ded90bb0fc8cf4db2deb824",
  "assets/media/panel-on-track-desktop-light.png":
    "b802313abbdb43b46045dda09c69156bb74a3e4e20e5a0e663dcb95788720861",
  "assets/media/setup-not-installed-desktop-dark.png":
    "ca245831d8bada97c307c2684fb5741ef7121505e793308d6d328c8bdedf1912",
  "assets/media/workspace-badges-dark.png":
    "855c3205929d258d4c9d42e250698275c786ea12dec7bc83e46441c0b1326a66",
};

function pngSize(file: string) {
  const data = readFileSync(join(root, file));
  return { png: data.subarray(0, 8).equals(PNG), width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

let packed: Promise<Set<string>> | undefined;
function shipped() {
  packed ??= promisify(execFile)("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root })
    .then(({ stdout }) => new Set(JSON.parse(stdout)[0].files.map((file: { path: string }) => file.path)));
  return packed;
}

// The shipped panel, fed a board reply through a mocked Paseo host.
const STEER = "Please keep the payment API unchanged.";
const clipboard = vi.fn();
const composer = { insertText: vi.fn(), focus: vi.fn() };
const rpc = new Map<string, (input: object) => Promise<unknown>>();
let push: (event: PanelEvent) => void;
let view: ReactTestRenderer | undefined;
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator", View: "View", Text: "Text", ScrollView: "ScrollView",
  Pressable: "Pressable", TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon", ProviderIcon: "ProviderIcon", copyText: (text: string) => clipboard(text),
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useWorkspaceLayout: () => ({ focused: "agent", visible: true }),
  useAgent: () => ({ title: "Demo", provider: "claude", status: "idle" }),
  useSubscription: (_contract: unknown, _input: object, receive: typeof push) => {
    useEffect(() => {}, []);
    push = receive;
    return { status: "live" };
  },
  useRpc: ({ name }: { name: string }) => rpc.get(name),
  usePaseo: () => ({ agents: { ref: () => ({ timeline: {
    refetch: async () => ({ agentId: "agent", epoch: "a", endCursor: { epoch: "a", seq: 1 }, entries: [] }),
  } }) } }),
  useComposers: () => [composer],
}));

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
}
async function show(panel: Panel) {
  view = undefined;
  act(() => {
    view = create(createElement(CompassPanel, {
      workspaceId: "demo", theme: { colors: {} }, layout: { compact: false },
      tab: { state: { workspaceId: "demo", agentId: "agent" }, setTitle: vi.fn(), setState: vi.fn() },
    } as unknown as PluginWorkspacePanelProps));
  });
  act(() => push({ state: "panel", port: 8742, binding: "a".repeat(64), panel: panelSchema.parse(panel) }));
  await settle();
}
function rendered() {
  return view!.root.findAll(n => String(n.type) === "Text").map(n => [n.props.children].flat().join("")).join(" ");
}
function control(label: string) {
  return view!.root.findByProps({ accessibilityRole: "button", accessibilityLabel: label }).props;
}
function offCourse() {
  const panel = structuredClone(fixture[1].body) as unknown as Panel;
  const at = panel.checked_at!;
  panel.reading_job = null;
  panel.drift_view.pill = { source: "analysis", level: "high", so_far: false };
  panel.drift_view.analysis = { level: "high", reasons: [], withheld: false };
  panel.drift_view.departures = ["goal"];
  panel.drift_view.lines = [{ key: "goal", state: "departs", clause: "Keep the payment API", detail: "Renamed a method.",
    cites: ["said", "undated"] }];
  panel.citations = [
    { fact_id: "said", number: "41", at: at - 120, type: "assistant_message", summary: "I renamed it." },
    { fact_id: "undated", number: null, at: null, type: "assistant_message", summary: "I dropped an argument." },
  ];
  return panel;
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

    it("The reader is told the first Compass release the plugin works with", async () => {
      expect(prose).toContain(`Compass ${FIRST_COMPASS} or newer`);
      expect([...prose.matchAll(/Compass (\d+\.\d+\.\d+) or newer/g)].map(([, version]) => version)).toEqual([FIRST_COMPASS]);
      expect(await discoverRelease(FIRST_COMPASS)).toBe("ok");
      expect(await discoverRelease(LAST_INCOMPATIBLE_COMPASS)).toBe("update-compass");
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

  it("The reader learns every destination Compass can name and what goes when it can't name one", () => {
    for (const destination of NAMED_DESTINATIONS) expect(prose, destination).toContain(destination);
    expect(sentence(/Amazon Bedrock/).join(" ")).toMatch(/host you configured/);
    expect(sentence(/Anthropic[^.]*OpenAI/).join(" ")).toMatch(/by default/i);
    const unnamed = sentence(/cannot name/).join(" ");
    expect(unnamed).toMatch(/goal/);
    expect(unnamed).toMatch(/no tool output/);
    expect(unnamed).toMatch(/agent's messages may quote it/);
  });

  it("The reader learns which session words, tool output and CLI details a check sends", () => {
    const press = sentence(/Check progress press/).join(" ");
    expect(press).toMatch(/including some tool output/);
    const activity = sentences.slice(sentences.findIndex(text => /Check progress press/.test(text))).slice(0, 3).join(" ");
    expect(activity).toMatch(/your messages/);
    expect(activity).toMatch(/agent's messages/);
    expect(activity).toMatch(/commands/);
    expect(activity).toMatch(/paths of files/);
    expect(sentence(/email address/).join(" ")).toMatch(/device/);
  });

  it("The reader learns that CI results a check reads can go on to the model", () => {
    expect(sentence(/GitLab merge request/).join(" ")).toMatch(/only when your goal names it by URL/);
    expect(sentence(/names and results/).join(" ")).toMatch(/model/);
  });

  it("The reader is told plugins are trusted code without a sandbox", () => {
    expect(prose).toMatch(/trusted[^.]*no sandbox|no sandbox[^.]*trusted|unsandboxed/i);
  });

  it("The reader learns that every paired app, phones included, can read and press", () => {
    const paired = sentence(/paired with this daemon/).join(" ");
    expect(paired).toMatch(/every Paseo app/);
    expect(paired).toMatch(/including phones/);
    expect(paired).toMatch(/goals, quotes and correction text/);
    expect(sentence(/start progress checks/).join(" ")).toMatch(/spend your daily allowance/);
  });

  it("The reader learns the session paths are defaults and that the focused agent's title and status are read", () => {
    for (const path of ["~/.claude/projects", "~/.codex/sessions"]) {
      expect(prose, path).toContain(`\`${path}\` by default`);
    }
    expect(prose).toMatch(/focused agent's title and status/);
  });

  describe("the shipped panel", () => {
    beforeEach(() => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      vi.clearAllMocks();
      clipboard.mockResolvedValue(undefined);
      composer.focus.mockResolvedValue(undefined);
      rpc.clear();
      rpc.set("correction", async () => ({ state: "correction", starter: STEER, parts: [STEER] }));
      rpc.set("register", async () => ({ state: "registered" }));
      for (const name of ["press", "cancel", "save"]) rpc.set(name, () => new Promise(() => {}));
    });
    afterEach(() => {
      if (view) act(() => view!.unmount());
      vi.unstubAllGlobals();
    });

    it("The reader can use each control the overview names in the panel itself", async () => {
      await show(offCourse());
      for (const [label, named] of [["Edit goal"], ["Check progress again", "Check progress"], ["Show technical details"],
        ["What is sent"], ["Put in composer"], ["Copy"]]) {
        expect(prose, label).toContain(named ?? label);
        expect(control(label).disabled, label).toBe(false);
      }
      expect(prose).toContain("Steer back");
      expect(rendered()).toContain("Steer back");
      await act(async () => { await control("Copy").onPress(); });
      expect(clipboard).toHaveBeenCalledWith(STEER);
      await act(async () => { await control("Put in composer").onPress(); });
      expect(composer.insertText).toHaveBeenCalledWith(STEER);

      const running = structuredClone(fixture[1].body) as unknown as Panel;
      act(() => view!.unmount());
      await show(running);
      expect(prose).toContain("Cancel");
      expect(control("Cancel").disabled).toBe(false);
    });

    it("The reader is told a quote's entry number and time appear only when Compass has them", async () => {
      await show(offCourse());
      expect(rendered()).toMatch(/#41 · \d\d:\d\d/);
      expect(rendered()).toContain("Entry number unavailable · Time unavailable");
      expect(sentence(/entry number and time/).join(" ")).toMatch(/when Compass has them/);
      expect(prose).not.toMatch(/Each quote shows|A quote shows its entry number/);
    });

    it("The reader sees a real clock time for a stored check, never an age", async () => {
      await show(offCourse());
      expect(rendered()).toMatch(/Checked at \d\d:\d\d/);
      expect(rendered()).not.toMatch(/min ago/);
    });
  });

  it("The reader learns which checks a workspace badge counts and when it stays hidden", () => {
    // The pinned board answer for a stored Claude Code check.
    const stored = { ...(fixture[3].body.checks as Record<string, unknown>[])[0], workspaceId: "w", agentId: "a", status: "ok" };
    type Change = { level: string | null; absence: string | null; out_of_date?: boolean };
    const one = (change: Change) => worst([{ ...stored, ...change }] as Checks, "w");
    // Codex, Can't tell and withheld checks add nothing; any stored check that is out of date shows Out of date.
    expect(one({ level: null, absence: "departure-only" })).toBeNull();
    expect(one({ level: null, absence: "cant-tell" })).toBeNull();
    expect(one({ level: "high", absence: "withheld" })).toBeNull();
    expect(one({ level: null, absence: "departure-only", out_of_date: true })?.label).toBe("Out of date");
    expect(one({ level: "high", absence: null })?.label).toBe("Off course");
    const badge = overview.split(/\n\n/).filter(part => /badge/i.test(part)).join(" ").replace(/\s+/g, " ");
    expect(badge).toMatch(/Claude Code check/);
    expect(badge).toMatch(/Codex, Can't tell and withheld checks add nothing/);
    expect(badge).toMatch(/no badge/);
    expect(prose).not.toMatch(/badge on each workspace row in the sidebar shows the worst stored progress check/);
  });
});

describe("the registry card", () => {
  it("The reader reads a one-sentence description of what the plugin does now", () => {
    expect(manifest.description).toMatch(/^[A-Z][^.!?]*\.$/);
    expect(manifest.description).not.toMatch(/connection status/i);
    expect(manifest.description).toMatch(/Explorer/);
    expect(manifest.description).toMatch(/badge/i);
    expect(manifest.description).toMatch(/eligible/);
  });

  it("The listing adds no version and changes only the listing fields", () => {
    expect(Object.keys(manifest).sort()).toEqual(["description", "icon", "id", "media", "name", "requirements"]);
  });

  it("The reader sees English screenshots shipped in the package, the panel on desktop dark first", async () => {
    expect(Array.isArray(manifest.media)).toBe(true);
    expect(manifest.media.length).toBeGreaterThanOrEqual(3);
    const files = await shipped();
    for (const path of manifest.media as string[]) {
      expect(path).toMatch(/^assets\/media\/[a-z0-9-]+\.png$/);
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(pngSize(path).png, path).toBe(true);
      expect(files.has(path), path).toBe(true);
    }
    expect(files.has(manifest.icon)).toBe(true);
    // The card thumbnail: the Explorer panel at the desktop reference width, dark theme.
    const [thumbnail] = manifest.media as string[];
    expect(thumbnail).toMatch(/panel.*dark/);
    expect(pngSize(thumbnail).width).toBe(392);
    // A setup state and the workspace badge are among the screenshots.
    expect(manifest.media.some((path: string) => /setup/.test(path))).toBe(true);
    expect(manifest.media.some((path: string) => /badge/.test(path))).toBe(true);
  }, 60_000);

  it("The reader's listing page ships with the package", async () => {
    expect((await shipped()).has("OVERVIEW.md")).toBe(true);
  }, 60_000);

  it("The reader sees the reviewed images, the Off course panel as the thumbnail", () => {
    expect(manifest.media).toEqual(Object.keys(MEDIA));
    for (const [path, sha256] of Object.entries(MEDIA)) {
      expect(createHash("sha256").update(readFileSync(join(root, path))).digest("hex"), path).toBe(sha256);
    }
  });
});
