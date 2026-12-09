#!/usr/bin/env node
// Package check: paseo-plugin.json is well formed, the entry files compile and their imports
// resolve (bundled with esbuild, host-provided modules left external), and the client bundle pulls
// in only modules the Paseo app provides, never Node built-ins or server code.
import { Buffer } from "node:buffer";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { FETCH_BAN } from "../eslint.config.mjs";

// The package to check: this one, or the folder given as the first argument (the tests use a copy).
const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
const problems = [];
const fail = (message) => problems.push(message);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const readJson = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));

// ------------------------------------------------------------------ manifest
const manifest = readJson("paseo-plugin.json");
const pkg = readJson("package.json");
if (typeof manifest.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) {
  fail(`paseo-plugin.json: id must be lowercase letters, digits and dashes, got ${JSON.stringify(manifest.id)}`);
} else if (manifest.id !== pkg.name) {
  fail(`paseo-plugin.json: id ${manifest.id} differs from package.json name ${pkg.name}`);
}
if (typeof manifest.name !== "string" || !manifest.name.trim()) fail("paseo-plugin.json: name must be a non-empty string");
const range = manifest.requirements?.paseo;
const rangeMatch = typeof range === "string" ? /^(>=|\^|~)?\s*(\d+)\.(\d+)\.(\d+)$/.exec(range.trim()) : null;
if (!rangeMatch) {
  fail(`paseo-plugin.json: requirements.paseo must be a version range like ">=0.19.1", got ${JSON.stringify(range)}`);
} else {
  // The SDK this plugin builds against must itself satisfy the declared minimum.
  const sdk = readJson("node_modules/@getpaseo/plugin/package.json").version.split(".").map(Number);
  const min = rangeMatch.slice(2, 5).map(Number);
  const cmp = sdk[0] - min[0] || sdk[1] - min[1] || sdk[2] - min[2];
  if (cmp < 0) fail(`paseo-plugin.json: requirements.paseo ${range} is newer than @getpaseo/plugin ${sdk.join(".")}`);
}
// Listing data the registry grades: a one-sentence description, a PNG icon in the package, and
// screenshots as https image URLs (the registry accepts png, jpg, jpeg, webp, gif, mp4 and webm, not SVG).
if (typeof manifest.description !== "string" || !/\p{L}/u.test(manifest.description)) {
  fail("paseo-plugin.json: description must be a sentence with at least one letter");
}
if (typeof manifest.icon !== "string" || !/\.png$/i.test(manifest.icon)) {
  fail("paseo-plugin.json: icon must be a .png path");
} else if (!existsSync(join(root, manifest.icon))) {
  fail(`paseo-plugin.json: icon ${manifest.icon} does not exist`);
} else if (!readFileSync(join(root, manifest.icon)).subarray(0, 8).equals(PNG_SIGNATURE)) {
  fail(`paseo-plugin.json: icon ${manifest.icon} is not a PNG file`);
} else if (!(pkg.files ?? []).some((entry) => manifest.icon === entry || manifest.icon.startsWith(`${entry}/`))) {
  fail(`package.json: files must include ${manifest.icon}`);
}
if (!Array.isArray(manifest.media) || manifest.media.length === 0) {
  fail("paseo-plugin.json: media must list at least one screenshot");
} else {
  for (const url of manifest.media) {
    if (typeof url !== "string" || !/^https:\/\/\S+\.(png|jpe?g|webp|gif|mp4|webm)$/i.test(url)) {
      fail(`paseo-plugin.json: media entry is not an https image or video URL: ${JSON.stringify(url)}`);
    }
  }
}

// ------------------------------------------------------------------ entries
const entries = {
  client: ["index.client.tsx", "index.client.ts"].find((f) => existsSync(join(root, f))),
  server: ["index.server.ts", "index.server.tsx"].find((f) => existsSync(join(root, f))),
};
if (!entries.client && !entries.server) fail("no index.client.ts(x) or index.server.ts(x) entry");
for (const entry of Object.values(entries)) {
  if (entry && !pkg.files?.includes(entry)) fail(`package.json files does not ship ${entry}`);
}
for (const dir of ["client", "server", "shared"]) {
  if (existsSync(join(root, dir)) && !pkg.files?.includes(`${dir}/`)) fail(`package.json files does not ship ${dir}/`);
}

// Modules the Paseo app hands to plugins at runtime.
const HOST = ["react", "react-native", "@tanstack/react-query", "zod"];
const isHost = (path) =>
  HOST.some((m) => path === m || path.startsWith(`${m}/`)) ||
  path === "@getpaseo/plugin" ||
  path.startsWith("@getpaseo/plugin/");
const external = [...HOST, ...HOST.map((m) => `${m}/*`), "@getpaseo/plugin", "@getpaseo/plugin/*"];

async function bundle(entry, platform) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform,
    jsx: "automatic",
    logLevel: "silent",
    // Node built-ins stay external on the client too, so the import check below can name them.
    external: platform === "node" ? external : [...external, "node:*"],
  });
  return result.metafile;
}

/** Why lint's fetch ban does not cover bundled file `input`, or null when it does. */
function fetchBanGap(input) {
  if (input.startsWith("../") || input.startsWith("/")) return "it is outside the package";
  if (FETCH_BAN.ignoredDirs.some((dir) => input.startsWith(dir))) return "ESLint ignores its folder";
  if (input.startsWith(FETCH_BAN.testDir)) return "it is under test/";
  if (FETCH_BAN.toolConfig.includes(input)) return "it is a tool config file";
  const extension = /\.([^./]+)$/.exec(input)?.[1];
  if (!extension || !FETCH_BAN.extensions.includes(extension)) return "it is not a source file the ban lints";
  return null;
}

async function check(kind, entry, platform) {
  let metafile;
  try {
    metafile = await bundle(entry, platform);
  } catch (error) {
    for (const e of error.errors ?? [error]) {
      const where = e.location ? `${e.location.file}:${e.location.line}: ` : "";
      fail(`${kind} bundle: ${where}${e.text ?? e.message}`);
    }
    return;
  }
  const inputs = Object.keys(metafile.inputs);
  const externals = new Set();
  for (const input of Object.values(metafile.inputs)) {
    for (const imp of input.imports) if (imp.external) externals.add(imp.path);
  }
  if (kind === "client") {
    for (const path of externals) {
      if (!isHost(path)) fail(`client bundle imports ${path}, which the Paseo app does not provide`);
    }
    for (const input of inputs) {
      if (input.startsWith("server/") || input.startsWith("index.server")) {
        fail(`client bundle includes server code: ${input}`);
      }
      if (input.startsWith("node_modules/")) fail(`client bundle inlines a dependency: ${input}`);
    }
  } else {
    for (const input of inputs) {
      if (input.startsWith("client/") || input.startsWith("index.client")) {
        fail(`server bundle includes client code: ${input}`);
      }
    }
  }
  const local = inputs.filter((i) => !i.startsWith("node_modules/"));
  // Only relay.ts's request() may make requests, and ESLint enforces that only on the files its
  // fetch ban lints. Every bundled file must be one of them, or a fetch in it would ship unchecked.
  for (const input of local) {
    const reason = fetchBanGap(input);
    if (reason) {
      fail(
        `${kind} bundle includes ${input}, which ESLint's fetch ban does not check (${reason}); ` +
          "move the code into plugin source so its requests are held to request() in relay.ts",
      );
    }
  }
  console.log(`${kind}: ${entry} bundled, ${local.length} files, imports ${[...externals].sort().join(", ") || "nothing"}`);
}

if (entries.client) await check("client", entries.client, "neutral");
if (entries.server) await check("server", entries.server, "node");

// ------------------------------------------------------------------ shared and client stay off server/
// Paseo refuses a shared or client module that imports from server/, a type-only import included. esbuild
// drops type imports, so the bundles above cannot see one; the source is read instead.
function sourcesUnder(dir) {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourcesUnder(`${dir}/${entry.name}`) : /\.(ts|tsx)$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
  );
}
for (const file of [...sourcesUnder("shared"), ...sourcesUnder("client"), ...(entries.client ? [entries.client] : [])]) {
  const source = readFileSync(join(root, file), "utf8");
  for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']*)["']/g)) {
    const target = relative(root, resolve(root, dirname(file), match[1]));
    if (target === "server" || target.startsWith("server/") || target.startsWith("index.server")) {
      fail(`${file} imports ${match[1]}: shared and client code may not import from server/, types included`);
    }
  }
}

if (problems.length) {
  console.error(`\ncheck-plugin: ${problems.length} problem(s) in ${relative(process.cwd(), root) || "."}`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-plugin: ${manifest.id} ok`);
