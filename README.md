# paseo-plugins

Spacedock's plugins for [Paseo](https://paseo.sh).

| Plugin | Folder | What it does |
| --- | --- | --- |
| Spacedock Review | [`spacedock-review/`](spacedock-review/) | Read and comment on a Spacedock Review document in a Paseo side panel. Agents show a review card with the `spacedock_review_show` tool. |
| Compass | [`compass/`](compass/) | Follow a Claude Code or Codex session in Explorer, edit its goal and check progress. |

Each plugin's `OVERVIEW.md` covers what it needs, what it reads and where it sends data.

## Install

Install a plugin from this repository by its folder name:

```bash
paseo plugin install git:spacedock-dev/paseo-plugins:spacedock-review
paseo plugin install git:spacedock-dev/paseo-plugins:compass
```

Compass also needs the Compass dashboard running on the same computer as the Paseo daemon. See [`compass/OVERVIEW.md`](compass/OVERVIEW.md#setup).

Plugins are trusted code. The server half runs on the Paseo daemon's computer, and the client half runs inside the Paseo app.

## How the repository is laid out

Every plugin is a self-contained top-level folder:

- Each folder has its own `paseo-plugin.json`, `package.json`, lockfile, `tsconfig.json` and `OVERVIEW.md`.
- There is no root package, and plugins share no code. You can install, typecheck and publish any folder on its own.

Inside a plugin folder, Paseo splits the code by where it runs:

| Path | Runs in |
| --- | --- |
| `index.client.tsx` and `client/` | The Paseo app |
| `index.server.ts` and `server/` | A daemon subprocess |
| `shared/` | Both. It holds the contracts the two halves import. |

## Working on a plugin

```bash
cd spacedock-review
npm ci
npm run ci                              # typecheck, lint, test, check
paseo plugin install "$PWD"             # once, by path
paseo plugin reload spacedock-review    # after each change
```

`npm run ci` runs the same checks CI does:

| Script | What it does |
| --- | --- |
| `typecheck` | Runs `tsc`. |
| `lint` | Runs ESLint. |
| `test` | Runs the Vitest unit tests in `test/`, which cover the non-UI code. |
| `check` | Runs `scripts/check-plugin.mjs`. See [The package check](#the-package-check). |
| `check:api` | Spacedock Review only. Runs `scripts/check-api.mjs`. See [The API check](#the-api-check). |

To try the plugin the way CI installs it, commit your changes and run this from the repository root:

```bash
node .github/scripts/install-plugin.mjs spacedock-review
```

[The install test](#the-install-test) explains what it does.

## What CI checks

### Which plugins run

On a pull request, CI runs `npm ci` and `npm run ci` in each plugin folder the pull request changes. It runs every plugin when the pull request changes `.github/`, and on every push to `main`.

`.github/scripts/changed-plugins.mjs` picks the folders. A plugin is any top-level folder that holds a `package.json` and whose name does not start with a dot. In a pull request, a folder that held a `package.json` at the base counts too, so deleting a plugin's `package.json` fails its job.

### The package check

`scripts/check-plugin.mjs` validates `paseo-plugin.json` and bundles both entries with esbuild. It fails when the client bundle:

- imports anything other than `react`, `react-native`, `@tanstack/react-query`, `zod` and `@getpaseo/plugin*`
- pulls in Node built-ins
- pulls in code from `server/`

It also reads the source. Starting from the client entry and every file under `shared/` and `client/`, it follows each local module they reach. Along the way:

- No reference may select a file under `server/` or the server entry. That includes type-only imports and `/// <reference>` directives.
- A dynamic `import()` or `require()` must take a string literal, or a `const` in the same file that is bound to one.

Each breach is reported with its file and line:

```text
shared/a.ts:3 imports ../server/relay: shared and client code may not import from server/, types included
client/a.ts:7 calls import() with a path that is not a string literal or a const bound to one: shared and client code must name what it loads, so it can be shown not to be server code
```

### The API check

In `spacedock-review`, `npm run ci` also runs `npm run check:api` (`scripts/check-api.mjs`). It checks two things:

- The committed API types match what the pinned OpenAPI document generates.
- Only `shared/review-paths.ts` holds a Review route segment: `api`, `.well-known` or `r`, as in `/api/…`.

If text elsewhere holds one of those segments but is not a route, such as help text, mark it with a `// check-api: not-a-route` comment on its line or the line above.

### The install test

After `npm run ci`, CI installs the plugin into a throwaway Paseo daemon with `.github/scripts/install-plugin.mjs <folder>`. The script:

1. Clones the repository at `HEAD` into a temporary folder, the way a Git install gets it.
2. Installs `@getpaseo/cli` at the minimum version in the plugin's `requirements.paseo`, which must read `>=X.Y.Z`.
3. Starts a daemon in a temporary home and installs the plugin folder from the clone.
4. Passes only when `paseo plugin ls` shows the plugin `running`.

On any failure it prints `paseo plugin logs <id>` and the daemon log. It never touches `~/.paseo`, so it is safe to run locally.

Because it works from a clone, it sees only what is committed:

- Tracked files are included. Tracked symlinks stay links, and a tracked `node_modules` is included.
- Untracked, ignored and uncommitted files are left out, including an untracked `node_modules`.
- `requirements.paseo` is read from the clone too. Commit local edits before you run it.

When a pull request changes `.github/`, `.github/scripts/install-fixtures.mjs` also checks that the fixtures in `.github/install-test/fixtures/` fail the install test. One has a server entry that throws, and the other imports a devDependency.

### The briefing check

Each plugin keeps a `BRIEFING.md` that describes what it does today. A pull request that changes a plugin's code must update that file, or say `Briefing: no change` in its description. The check reads the description fresh, so after you edit it, rerun the `briefing` job.

## Releases

Each plugin is released on its own, by [Release Please](https://github.com/googleapis/release-please) in manifest mode:

- Each plugin has its own version, `CHANGELOG.md` and tags, named `<folder>-v<version>`, for example `spacedock-review-v0.1.0`.
- On each push to `main`, the `release` workflow (`.github/workflows/release.yml`) reads the conventional commits that touch each plugin folder. Release Please skips a commit whose title is not conventional, so scope titles to the folder, for example `fix(compass): …`.
- It opens or updates one release pull request per plugin. That pull request bumps the version in `package.json` and `package-lock.json`, writes `CHANGELOG.md` and updates `.release-please-manifest.json`.
- Below 1.0.0, `feat` bumps the patch version and a breaking change bumps the minor version.
- The workflow signs in as the organization's release GitHub App (secrets `RP_APP_ID` and `RP_APP_PRIVATE_KEY`), so release pull requests run CI like any other pull request.

Merging a release pull request is the release: it tags the plugin and creates its GitHub release. Release pull requests are never set to auto-merge.

### Before you merge a release pull request

The Paseo registry reviews each release before listing it. Check these on the release pull request's head:

- Listing media are package-relative paths inside the plugin folder, not links to `main`.
- `OVERVIEW.md` has no em dashes, badges, changelog, license or contributing sections. It says where the plugin sends data, including the model provider.
- Every `resolved` URL in the lockfile is on the public npm registry.
- The tagged commit is reachable by a normal clone.
- The source is readable, with no minified bundle.
- No request reaches a model with tools, and nothing bypasses permissions.

### After a release

The registry does not pick up a Git plugin's new release on its own. Submit each release through the [Submit a plugin](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml) form on getpaseo/plugins, with the folder URL pinned to the new tag, for example:

```text
https://github.com/spacedock-dev/paseo-plugins/tree/compass-v0.1.0/compass
```

A bot opens a review pull request, and a reviewing agent inspects the code. The listing updates once that pull request merges.

### Releasing a new plugin

Add the plugin's folder to `packages` in `release-please-config.json`:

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
