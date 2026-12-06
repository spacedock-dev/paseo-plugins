#!/usr/bin/env node
// Checks that install-plugin.mjs fails the plugins it should: each fixture under
// .github/install-test/fixtures must fail to install, and the output must show its error.
//
// Usage: node install-fixtures.mjs
// Exits 0 when every fixture failed as expected, 1 otherwise.

import { fileURLToPath } from "node:url";

import { installCheck } from "./install-plugin.mjs";

const fixtures = fileURLToPath(new URL("../install-test/fixtures/", import.meta.url));

// Fixture folder, and text its failure output must contain.
const cases = [
  // The server entry throws while it loads.
  ["throws-on-load", "fixture-throws-on-load: server entry threw on load"],
  // The server entry imports a devDependency that Paseo does not provide.
  ["dev-dependency-import", 'Could not resolve "is-number"'],
];

let failures = 0;
for (const [name, expected] of cases) {
  console.log(`\n=== fixture ${name}: expect the install to fail with ${expected}`);
  const { ok, output } = await installCheck(`${fixtures}${name}`);
  if (ok) {
    console.log(`UNEXPECTED: fixture ${name} installed and runs`);
    failures += 1;
  } else if (!output.includes(expected)) {
    console.log(`UNEXPECTED: fixture ${name} failed, but its output does not contain ${expected}`);
    failures += 1;
  } else {
    console.log(`OK: fixture ${name} failed as expected`);
  }
}
process.exit(failures === 0 ? 0 : 1);
