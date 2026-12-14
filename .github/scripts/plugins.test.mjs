// Holds every plugin folder to the repository's wiring and to the registry's static checks.
//
// A plugin is any top-level folder with a package.json (listPlugins). Adding one without
// wiring it in everywhere below fails here, so CONTRIBUTING.md's "Adding a plugin" steps
// cannot be half done. The registry checks are the automatable half of the release
// checklist in CONTRIBUTING.md; the rest still needs a person.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { listPlugins } from "./changed-plugins.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const plugins = listPlugins(root);
const read = (path) => readFileSync(join(root, path), "utf8");
const json = (path) => JSON.parse(read(path));

// Plugins whose listing media are still remote links. Remove a plugin once its media move
// into its folder; the last test fails while a plugin listed here no longer needs it.
const REMOTE_MEDIA_PENDING = new Set(["spacedock-review"]);

test("the repository has plugins", () => {
  assert.ok(plugins.length > 0);
});

test("Release Please releases every plugin, and nothing else", () => {
  assert.deepEqual(Object.keys(json("release-please-config.json").packages).sort(), plugins);
  // A plugin joins the manifest with its first release, so the manifest may lag behind.
  for (const name of Object.keys(json(".release-please-manifest.json"))) {
    assert.ok(plugins.includes(name), `.release-please-manifest.json lists ${name}, which is not a plugin`);
  }
});

test("Dependabot has an npm entry for every plugin, and nothing else", () => {
  const directories = [...read(".github/dependabot.yml").matchAll(/^\s+directory: \/([a-z0-9-]+)\s*$/gm)]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(directories, plugins);
});

test("every issue form offers every plugin, and no folder that is not one", () => {
  const forms = readdirSync(join(root, ".github/ISSUE_TEMPLATE")).filter((name) => name.endsWith(".yml") && name !== "config.yml");
  assert.ok(forms.length > 0);
  for (const form of forms) {
    const offered = [...read(`.github/ISSUE_TEMPLATE/${form}`).matchAll(/^\s+- .+ \(([a-z0-9][a-z0-9-]*)\)\s*$/gm)]
      .map((match) => match[1])
      .sort();
    assert.deepEqual(offered, plugins, form);
  }
});

test("every plugin has a code owner", () => {
  const owned = read(".github/CODEOWNERS");
  for (const plugin of plugins) {
    assert.match(owned, new RegExp(`^/${plugin}/\\s+@`, "m"), plugin);
  }
});

test("the README and the changelog index list every plugin", () => {
  for (const plugin of plugins) {
    assert.ok(read("README.md").includes(`](${plugin}/)`), `README.md links ${plugin}/`);
    assert.ok(read("CHANGELOG.md").includes(`](${plugin}/CHANGELOG.md)`), `CHANGELOG.md links ${plugin}/CHANGELOG.md`);
  }
});

test("every lockfile installs from the public npm registry", () => {
  for (const plugin of plugins) {
    const lock = json(`${plugin}/package-lock.json`);
    for (const [name, entry] of Object.entries(lock.packages ?? {})) {
      if (entry.resolved && !entry.link) {
        assert.ok(entry.resolved.startsWith("https://registry.npmjs.org/"), `${plugin}: ${name} resolves from ${entry.resolved}`);
      }
    }
  }
});

test("every overview follows the registry's rules", () => {
  for (const plugin of plugins) {
    const overviews = readdirSync(join(root, plugin)).filter((name) => /^OVERVIEW(\..+)?\.md$/.test(name));
    assert.ok(overviews.includes("OVERVIEW.md"), `${plugin} has an OVERVIEW.md`);
    for (const name of overviews) {
      const text = read(`${plugin}/${name}`);
      const where = `${plugin}/${name}`;
      assert.doesNotMatch(text, /[–—]/, `${where} has an em or en dash`);
      assert.doesNotMatch(text, /\bpaseo plugin (add|install)\b|\bnpm (install|i)\b/, `${where} has an install command`);
      assert.doesNotMatch(text, /^#+\s*(changelog|licen[cs]e|contributing)\b/im, `${where} has a changelog, license or contributing section`);
      assert.doesNotMatch(text, /img\.shields\.io|badge\.svg/i, `${where} has a badge`);
    }
  }
});

test("listing media are files inside the plugin folder", () => {
  for (const plugin of plugins) {
    const manifest = json(`${plugin}/paseo-plugin.json`);
    const media = [manifest.media ?? [], ...Object.values(manifest.translations ?? {}).map((t) => t.media ?? [])].flat();
    const remote = media.filter((path) => /^[a-z]+:/i.test(path));
    if (REMOTE_MEDIA_PENDING.has(plugin)) {
      assert.ok(remote.length > 0, `${plugin} has no remote media now: remove it from REMOTE_MEDIA_PENDING`);
      continue;
    }
    assert.deepEqual(remote, [], `${plugin} lists remote media`);
    for (const path of media) {
      assert.ok(existsSync(join(root, plugin, path)), `${plugin}: ${path} is missing`);
    }
  }
});
