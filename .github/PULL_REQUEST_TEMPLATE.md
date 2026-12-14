<!--
Title: a conventional commit scoped to the plugin folder, such as
`fix(compass): keep the badge after a reload`. The title becomes the squash commit, and
Release Please skips a commit whose title is not conventional.
-->

## What changes

## Why

<!-- Link the issue, such as `Closes #123`. Compass plugin work is tracked in spacedock-dev/compass: `Closes spacedock-dev/compass#123`. -->

## How it was checked

- [ ] `npm run ci` passes in each plugin folder this changes.
- [ ] The install test passes after committing: `node .github/scripts/install-plugin.mjs <folder>`.
- [ ] A visible change has a screenshot, taken with the app in English.

<!-- Changed a plugin's code but not its BRIEFING.md? Add a line to this description that reads exactly "Briefing: no change", or the briefing check fails. -->
