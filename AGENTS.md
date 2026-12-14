# Paseo plugins

Keep one top-level folder per plugin, each with its own `package.json`. Route all network
calls through the plugin's one request function. It must refuse redirects. ESLint bans
`fetch` elsewhere. Compass sends requests only to `127.0.0.1`.

## Checks

- In the plugin folder, run `npm ci` and `npm run ci` (typecheck, lint without warnings,
  Vitest, package check and any API check). `npm run gen:api --if-present` must leave the tree clean.
- From the root after committing, run `node .github/scripts/install-plugin.mjs <folder>`.
  It clones HEAD and starts a temporary loopback daemon at the minimum Paseo version.
  During a burndown, run it once under the suite lock before hand-back.
- For changes under `.github/`, also run `node --test '.github/scripts/*.test.mjs'`
  and `node .github/scripts/install-fixtures.mjs` from the root.

## Pull requests and releases

- Scope conventional commit and PR titles to the plugin folder, for example
  `feat(compass): add the Explorer panel`. The PR title becomes the squash commit.
- When plugin code changes, update its `BRIEFING.md` or put `Briefing: no change` in
  the PR body. After editing the body, rerun the `briefing` job.
- Compass plugin issues live in spacedock-dev/compass. Use `Closes spacedock-dev/compass#N`.
- Squash merge one PR at a time. Only `ci` is required on `main`, and a branch must be
  up to date with `main` to merge. There is no merge queue, so after each merge run
  `gh pr update-branch <n>` on the next PR and wait for `ci` again.
- Never edit a version, `CHANGELOG.md` or `.release-please-manifest.json` by hand.
  Merging a Release Please PR is a release. Leave it to the owner and never enable auto-merge.
