#!/usr/bin/env node
// The one way this package runs the type generator (openapi-typescript). `npm run gen:api`,
// scripts/check-api.mjs and test/api-drift.test.ts all come through here.
//
// Rule: every file reaches the generator as a file URL, never as a path. The generator resolves a path
// against the working folder as if it were a URL, so a `#` in a folder name cuts the path short, a space or
// `%` is read as an escape, and a Windows drive letter is read as a URL scheme. A file URL has none of that.
//
// Rule: the generator runs in a folder whose name it can read. It builds a URL from its working folder before
// it looks at its arguments, and fails on a `%` there; so it is started at the file system's root, and the
// folder this was called from never reaches it.
//
// Rule: a path that is compared or printed is written with `/`, whatever the platform gave.
import { execFile, execFileSync } from "node:child_process";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = nodePath.join(here, "node_modules/openapi-typescript/bin/cli.js");

/** The pinned document and the committed types, from the package root. */
export const SPEC = "openapi/review-api.json";
export const GENERATED = "shared/generated/review-api.d.ts";

/**
 * `path` as a file URL. It must be absolute. `windows` says how the path is written (drive letters, UNC,
 * either separator); by default it is this platform's way.
 */
export function fileUrl(path, { windows = process.platform === "win32" } = {}) {
  const absolute = (windows ? nodePath.win32 : nodePath.posix).isAbsolute(path);
  if (!absolute) throw new TypeError(`The generator takes absolute paths; got ${slashed(path)}`);
  // The generator refuses an argument with a `*` in it as a glob, so a `*` in a name is escaped. It is the only
  // glob character the generator looks for; `?` is escaped by pathToFileURL, and `[ ] { }` pass as they are.
  return pathToFileURL(path, { windows }).href.replaceAll("*", "%2A");
}

/** The folder the generator is started in: the root of the drive this package is on. */
const RUN_IN = nodePath.parse(here).root;

/** The generator's arguments for reading `spec` and writing `out`: file URLs only. */
export function generatorArgs(spec, out, options) {
  return [fileUrl(spec, options), "-o", fileUrl(out, options)];
}

/** `path` with `/` for every separator, so the same file reads the same on every platform. */
export function slashed(path) {
  return path.replaceAll("\\", "/");
}

/** `file` from `root`, written with `/`. `path` is the platform's path module, or another one in a test. */
export function relativeTo(root, file, path = nodePath) {
  return slashed(path.relative(root, file));
}

/** Runs the generator on `spec`, writing `out`. Both are absolute paths. Throws when it fails. */
export function generateSync(spec, out) {
  execFileSync(process.execPath, [CLI, ...generatorArgs(spec, out)], { stdio: "pipe", cwd: RUN_IN });
}

/** As generateSync, without blocking. */
export function generate(spec, out) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...generatorArgs(spec, out)], { cwd: RUN_IN }, (error) => (error ? reject(error) : resolve()));
  });
}

// `npm run gen:api`: writes the committed types from the pinned document.
if (process.argv[1] && nodePath.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    generateSync(nodePath.join(here, SPEC), nodePath.join(here, GENERATED));
    console.log(`gen:api: ${GENERATED} written from ${SPEC}`);
  } catch (error) {
    console.error(`gen:api: the generator failed\n${error.stderr ?? error.message}`);
    process.exit(1);
  }
}
