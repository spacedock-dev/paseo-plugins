# paseo-plugins

Spacedock plugins for [Paseo](https://paseo.sh).

| Plugin | Folder | What it does |
| --- | --- | --- |
| Spacedock Review | [`spacedock-review/`](spacedock-review/) | Read and comment on a Spacedock Review document in a Paseo side panel. Agents show a review card with the `spacedock_review_show` tool. |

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

CI runs `npm ci` and `npm run ci` in each plugin folder a pull request changes (every plugin when `.github/` changes, and on each push to `main`); `.github/scripts/changed-plugins.mjs` picks the folders, and a plugin is a top-level folder, not starting with a dot, that holds a `package.json` (or, in a pull request, held one at the base, so deleting a plugin's `package.json` fails its job). `npm run ci` is `typecheck` (tsc), `lint` (ESLint), `test` (Vitest unit tests for the non-UI code in `test/`) and `check` (`scripts/check-plugin.mjs`: validates `paseo-plugin.json`, bundles both entries with esbuild, and fails if the client bundle imports anything but `react`, `react-native`, `@tanstack/react-query`, `zod` and `@getpaseo/plugin*`, or pulls in Node built-ins or `server/` code).

After `npm run ci`, CI installs the plugin into a throwaway Paseo daemon (`.github/scripts/install-plugin.mjs <folder>`): it clones the repository at `HEAD` into a temporary folder, as a Git install gets it (tracked files only, so tracked symlinks stay links and a tracked `node_modules` is included; untracked, ignored and uncommitted files, including an untracked `node_modules`, are not; `requirements.paseo` is read from the clone too, so commit local edits before running it), installs `@getpaseo/cli` at the minimum version in `requirements.paseo` (which must read `>=X.Y.Z`), starts a daemon in a temporary home, installs the plugin folder from the clone there and passes only when `paseo plugin ls` shows the plugin `running`. On any failure it prints `paseo plugin logs <id>` and the daemon log. Run it locally the same way; it never touches `~/.paseo`. When a pull request changes `.github/`, `.github/scripts/install-fixtures.mjs` also checks that the fixtures in `.github/install-test/fixtures/` (a server entry that throws, one that imports a devDependency) fail it.

## License

[Apache-2.0](LICENSE).
