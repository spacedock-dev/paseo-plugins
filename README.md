# paseo-plugins

Spacedock plugins for [Paseo](https://paseo.sh).

| Plugin | Folder | What it does |
| --- | --- | --- |
| Spacedock Review | [`spacedock-review/`](spacedock-review/) | Read and comment on a Spacedock Review document in a Paseo side panel. Agents show a review card with the `spacedock_review_show` tool. |
| Compass | [`compass/`](compass/) | Follow a Claude Code or Codex session in Explorer, edit its goal and check progress. |

## Install

```bash
paseo plugin install git:spacedock-dev/paseo-plugins:spacedock-review
```

Plugins are trusted code: the server half runs on the Paseo daemon host, the client half inside the Paseo app.

## Layout

Each plugin folder is self-contained: its own `paseo-plugin.json`, `package.json`, lockfile, `tsconfig.json` and `OVERVIEW.md`. There is no root package and no shared code between plugins, so a folder can be installed, typechecked and published on its own.

Inside a plugin folder, Paseo's runtime split applies: `index.client.tsx` and `client/` run in the app, `index.server.ts` and `server/` run in a daemon subprocess, `shared/` holds contracts both import.

## Working on a plugin

```bash
cd spacedock-review
npm ci
npm run ci                         # typecheck, lint, test, check
paseo plugin install "$PWD"        # once, by path
paseo plugin reload spacedock-review   # after each change
```

CI runs `npm ci` and `npm run ci` in each plugin folder a pull request changes (every plugin when `.github/` changes, and on each push to `main`); `.github/scripts/changed-plugins.mjs` picks the folders, and a plugin is a top-level folder, not starting with a dot, that holds a `package.json` (or, in a pull request, held one at the base, so deleting a plugin's `package.json` fails its job). `npm run ci` is `typecheck` (tsc), `lint` (ESLint), `test` (Vitest unit tests for the non-UI code in `test/`) and `check` (`scripts/check-plugin.mjs`: validates `paseo-plugin.json`, bundles both entries with esbuild, and fails if the client bundle imports anything but `react`, `react-native`, `@tanstack/react-query`, `zod` and `@getpaseo/plugin*`, or pulls in Node built-ins or `server/` code. It also reads the source: starting from every file under `shared/` and `client/` and the client entry, and following the local modules they reach, no reference may select a file under `server/` or the server entry, type-only imports and `/// <reference>` directives included. A dynamic `import()` or `require()` there must take a string literal or a `const` of the same file bound to one). In `spacedock-review`, `npm run ci` also runs `npm run check:api` (`scripts/check-api.mjs`): the committed API types must be what the pinned OpenAPI document generates, and no text in the code outside `shared/review-paths.ts` may hold a Review route segment (`api`, `.well-known` or `r`, as in `/api/…`); text that holds one and is not a route, such as help text, carries a `// check-api: not-a-route` comment on its line or the line above.

A breach is reported with its file and line, as one of:

```text
shared/a.ts:3 imports ../server/relay: shared and client code may not import from server/, types included
client/a.ts:7 calls import() with a path that is not a string literal or a const bound to one: shared and client code must name what it loads, so it can be shown not to be server code
```

After `npm run ci`, CI installs the plugin into a throwaway Paseo daemon (`.github/scripts/install-plugin.mjs <folder>`): it clones the repository at `HEAD` into a temporary folder, as a Git install gets it (tracked files only, so tracked symlinks stay links and a tracked `node_modules` is included; untracked, ignored and uncommitted files, including an untracked `node_modules`, are not; `requirements.paseo` is read from the clone too, so commit local edits before running it), installs `@getpaseo/cli` at the minimum version in `requirements.paseo` (which must read `>=X.Y.Z`), starts a daemon in a temporary home, installs the plugin folder from the clone there and passes only when `paseo plugin ls` shows the plugin `running`. On any failure it prints `paseo plugin logs <id>` and the daemon log. Run it locally the same way; it never touches `~/.paseo`. When a pull request changes `.github/`, `.github/scripts/install-fixtures.mjs` also checks that the fixtures in `.github/install-test/fixtures/` (a server entry that throws, one that imports a devDependency) fail it.

## Releases

Each plugin has its own version, `CHANGELOG.md` and tags (`<folder>-v<version>`, for example `spacedock-review-v0.1.0`), managed by [Release Please](https://github.com/googleapis/release-please) in manifest mode. On each push to `main`, the `release` workflow (`.github/workflows/release.yml`) reads the conventional commits that touch each plugin folder and opens or updates one release pull request per plugin, which bumps the version in its `package.json` and `package-lock.json`, writes its `CHANGELOG.md` and updates `.release-please-manifest.json`. While a plugin is below 1.0.0, `feat` bumps the patch version and a breaking change bumps the minor version. The workflow signs in as the organization's release GitHub App (secrets `RP_APP_ID` and `RP_APP_PRIVATE_KEY`), so release pull requests run CI like any other pull request.

Merging a release pull request is a release: it tags the plugin and creates its GitHub release. Release pull requests are never set to auto-merge.

To release a new plugin, add its folder to `packages` in `release-please-config.json`:

```json
"my-plugin": {
  "release-type": "node",
  "component": "my-plugin",
  "package-name": "my-plugin",
  "changelog-path": "CHANGELOG.md",
  "bump-minor-pre-major": true,
  "bump-patch-for-minor-pre-major": true,
  "initial-version": "0.1.0"
}
```

Its first release pull request proposes `initial-version`.

## License

[Apache-2.0](LICENSE).
