# Paseo plugins

Keep one top-level folder per plugin, each with its own `package.json`. Route all network
calls through the plugin's one request function. It must refuse redirects. ESLint bans
`fetch` elsewhere. Compass sends requests only to `127.0.0.1`.

CONTRIBUTING.md is the human guide to the same process. Keep the two in step. Adding a
plugin follows its "Adding a plugin" steps, which `.github/scripts/plugins.test.mjs` enforces.

Before you write, change or review plugin code, read `.claude/skills/paseo-plugin-lessons/SKILL.md`.

## Checks

- In the plugin folder, run `npm ci` and `npm run ci` (typecheck, lint without warnings,
  Vitest, package check and any API check). `npm run gen:api --if-present` must leave the tree clean.
  Compass CI also runs the offline capture tests. Screenshots stay manual.
- From the root after committing, run `node .github/scripts/install-plugin.mjs <folder>`.
  It clones HEAD and starts a temporary loopback daemon at the minimum Paseo version.
  Add `latest` to test the latest Paseo. CI runs both.
  During a burndown, run it once under the suite lock before hand-back.
- From the root, run `node --test '.github/scripts/*.test.mjs'`. CI runs it on every pull
  request; it also checks each plugin's wiring and the registry rules a script can check.
- For changes under `.github/`, also run `node .github/scripts/install-fixtures.mjs`.

## Pull requests and releases

- Scope conventional commit and PR titles to the plugin folder, for example
  `feat(compass): add the Explorer panel`. The PR title becomes the squash commit.
- When plugin code changes, update its `BRIEFING.md` or put `Briefing: no change` in
  the PR body. After editing the body, rerun the `briefing` job.
- Compass plugin issues live in spacedock-dev/compass. Use `Closes spacedock-dev/compass#N`.
- Squash merge one PR at a time. Only `ci` is required on `main`, and a branch must be
  up to date with `main` to merge. There is no merge queue, so after each merge run
  `gh pr update-branch <n>` on the next PR and wait for `ci` again.
- Never edit a version, a plugin's `CHANGELOG.md` or `.release-please-manifest.json` by hand.
  Merging a Release Please PR is a release. Leave it to the owner and never enable auto-merge.
- After a release, run the `paseo-registry` skill (`.claude/skills/paseo-registry`). The Paseo
  registry never picks up a Git plugin's release on its own, so each one is submitted to
  getpaseo/plugins, on the owner's yes, and followed until the listing moves. The release
  workflow opens an issue as a reminder.
