#!/usr/bin/env node
// API check: the committed server/generated/review-api.d.ts is exactly what the generator makes from
// openapi/review-api.json, and no source file spells a Review service path by hand: paths live in
// shared/review-paths.ts, where each use is checked against the generated types.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
// The package to check: this one, or the folder given as the first argument (the tests use a copy).
const root = resolve(process.argv[2] ?? here);
const problems = [];

const SPEC = "openapi/review-api.json";
const GENERATED = "server/generated/review-api.d.ts";
const PATHS_MODULE = "shared/review-paths.ts";

// ------------------------------------------------------------------ generated file
const out = mkdtempSync(join(tmpdir(), "sdr-api-"));
try {
  const fresh = join(out, "review-api.d.ts");
  execFileSync(process.execPath, [join(here, "node_modules/openapi-typescript/bin/cli.js"), join(root, SPEC), "-o", fresh], {
    stdio: "pipe",
  });
  if (!existsSync(join(root, GENERATED))) {
    problems.push(`${GENERATED} is missing; run \`npm run gen:api\``);
  } else if (!readFileSync(fresh).equals(readFileSync(join(root, GENERATED)))) {
    problems.push(`${GENERATED} differs from what ${SPEC} generates; run \`npm run gen:api\` and commit the result`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

// ------------------------------------------------------------------ hand-written paths
// A service path at the start of a string or template, or right after `${…}`: "/api/…", `${origin}/r/…`.
// A whole address in prose ("https://host/r/<id>") and a pattern that only recognises a link are not paths built here.
const HAND_PATH = /["'`}]\/(?:api|\.well-known|r)\//;

function sources(dir) {
  const found = [];
  for (const name of readdirSync(join(root, dir))) {
    const file = dir === "." ? name : `${dir}/${name}`;
    if (statSync(join(root, file)).isDirectory()) {
      if (dir !== "." || ["client", "server", "shared"].includes(name)) found.push(...sources(file));
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      found.push(file);
    }
  }
  return found;
}

for (const file of sources(".")) {
  if (file === PATHS_MODULE) continue;
  readFileSync(join(root, file), "utf8")
    .split("\n")
    .forEach((line, index) => {
      // Comments may name a path; code may not.
      if (/^\s*(\/\/|\/?\*)/.test(line)) return;
      if (HAND_PATH.test(line)) problems.push(`${file}:${index + 1}: a Review path written by hand; use PATHS in ${PATHS_MODULE}`);
    });
}

if (problems.length) {
  for (const problem of problems) console.error(`check-api: ${problem}`);
  process.exit(1);
}
console.log("check-api: ok");
