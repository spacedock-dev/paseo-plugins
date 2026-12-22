# Contributing

Thanks for helping with the Spacedock plugins for Paseo. Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting a bug or asking for a feature

Open an issue with the [bug report or feature request form](https://github.com/spacedock-dev/paseo-plugins/issues/new/choose). The form asks which plugin it is about, and the issue is labelled `plugin: <folder>` from your answer.

- A security problem goes through [SECURITY.md](SECURITY.md), never a public issue.
- A problem with Paseo itself goes to [getpaseo/paseo](https://github.com/getpaseo/paseo/issues).
- The Compass plugin's development is tracked in [spacedock-dev/compass](https://github.com/spacedock-dev/compass), with the dashboard it reads from. A Compass issue opened here may be moved there.

For anything larger than a small fix, open an issue before writing code, so the change can be agreed first.

## What you need

- Node.js at the version in `.nvmrc`, and npm.
- Git.
- The Paseo CLI and a daemon to install a plugin into, for trying a change by hand. The install test brings its own.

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

`npm run ci` runs the same checks CI does. Node's version is in `.nvmrc`.
In Compass it also runs the [offline capture tests](compass/design/capture/README.md).
Screenshots stay manual.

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

On a pull request, CI runs `npm ci --ignore-scripts` and `npm run ci` in each plugin folder the pull request changes. It runs every plugin when the pull request changes `.github/`, and on every push to `main`.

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

CI then runs it again with `latest` as the second argument, which installs the latest `@getpaseo/cli` instead. A Paseo release can therefore fail a pull request that changed nothing wrong. The run on the minimum version shows which it is.

On any failure it prints `paseo plugin logs <id>` and the daemon log. It never touches `~/.paseo`, so it is safe to run locally.

Because it works from a clone, it sees only what is committed:

- Tracked files are included. Tracked symlinks stay links, and a tracked `node_modules` is included.
- Untracked, ignored and uncommitted files are left out, including an untracked `node_modules`.
- `requirements.paseo` is read from the clone too. Commit local edits before you run it.

When a pull request changes `.github/`, `.github/scripts/install-fixtures.mjs` also checks that the fixtures in `.github/install-test/fixtures/` fail the install test. One has a server entry that throws, and the other imports a devDependency.

### The briefing check

Each plugin keeps a `BRIEFING.md` that describes what it does today. A pull request that changes a plugin's code must update that file, or say `Briefing: no change` in its description. The check reads the description fresh, so after you edit it, rerun the `briefing` job.

### The repository checks

Every pull request also runs `node --test '.github/scripts/*.test.mjs'`. Besides the scripts' own tests, `plugins.test.mjs` checks each plugin folder:

- It is wired into the repository: Release Please, Dependabot, both issue forms, `CODEOWNERS`, the README and `CHANGELOG.md` all list it.
- It passes the registry checks a script can make. Its lockfile installs only from the public npm registry. Its `OVERVIEW.md` has no dashes, install commands, badges, or changelog, license or contributing sections. Its listing media are files inside its folder.

## Pull requests

- Keep a pull request to one plugin where you can.
- Title it as a conventional commit scoped to the plugin folder, such as `fix(compass): keep the badge after a reload`. The title becomes the squash commit, and Release Please skips a commit whose title is not conventional. A change outside every plugin takes no scope, such as `docs: …` or `ci: …`.
- Read [the lessons from earlier faults](.claude/skills/paseo-plugin-lessons/SKILL.md) before you change a plugin's code. The page says when to add one.
- When you change a plugin's code, update its `BRIEFING.md`, or add a line reading `Briefing: no change` to the description. [The briefing check](#the-briefing-check) has the details.
- Link the issue. Compass plugin work is tracked in spacedock-dev/compass, so use `Closes spacedock-dev/compass#123` there.
- Pull requests are squash merged one at a time. A branch must be up to date with `main` to merge, so expect to update it after another pull request lands.
- Never edit a plugin's version, its `CHANGELOG.md` or `.release-please-manifest.json` by hand. Release Please owns them.

## Releases

Each plugin is released on its own, by [Release Please](https://github.com/googleapis/release-please) in manifest mode:

- Each plugin has its own version, `CHANGELOG.md` and tags, named `<folder>-v<version>`, for example `spacedock-review-v0.1.0`.
- On each push to `main`, the `release` workflow (`.github/workflows/release.yml`) reads the conventional commits that touch each plugin folder.
- It opens or updates one release pull request per plugin. That pull request bumps the version in `package.json` and `package-lock.json`, writes `CHANGELOG.md` and updates `.release-please-manifest.json`.
- Below 1.0.0, `feat` bumps the patch version and a breaking change bumps the minor version.
- The workflow signs in as the organization's release GitHub App (secrets `RP_APP_ID` and `RP_APP_PRIVATE_KEY`), so release pull requests run CI like any other pull request.

Merging a release pull request is the release: it tags the plugin and creates its GitHub release. Release pull requests are never set to auto-merge.

### Before you merge a release pull request

The Paseo registry reviews each release before listing it. Check these on the release pull request's head. The repository checks cover the parts of the first three a script can check, except Spacedock Review's media, which are still links to `main`:

- Listing media are package-relative paths inside the plugin folder, not links to `main`.
- `OVERVIEW.md` has no em dashes, badges, changelog, license or contributing sections. It says where the plugin sends data, including the model provider.
- Every `resolved` URL in the lockfile is on the public npm registry.
- The tagged commit is reachable by a normal clone.
- The source is readable, with no minified bundle.
- No request reaches a model with tools, and nothing bypasses permissions.

### After a release

The registry does not pick up a Git plugin's new release on its own: it bumps npm plugins automatically, never Git ones. The release workflow opens an issue here as a reminder. Submit each release to getpaseo/plugins right after its release pull request merges, or paseo.sh/plugins and `paseo plugin update` keep serving the previous version.

`.github/scripts/registry-submit.mjs` compares each plugin's latest tag with its registry pin and prints the submission it would open. It posts nothing until you name the release you approved:

```bash
node .github/scripts/registry-submit.mjs                          # what is behind, and the issue it would open
node .github/scripts/registry-submit.mjs --submit compass-v0.1.2  # open that issue, under your GitHub account
```

It submits the folder URL pinned to the new tag, such as `https://github.com/spacedock-dev/paseo-plugins/tree/compass-v0.1.2/compass`, titled with the plugin's name and the listing's existing categories. It submits only a release newer than the registry's pin. It refuses a release that already has a submission in any spelling, a plugin with another submission or registry pull request still open, and a plugin that was never listed, which it leaves to the owner. The agent skill `.claude/skills/paseo-registry` runs the same steps and follows the review. To submit by hand instead, use the [Submit a plugin](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml) form with that URL and the plugin's name as the title.

A bot opens a review pull request within a minute, and a reviewing agent inspects the code. Reviews have taken from about 20 minutes to about 22 hours. The listing updates once that pull request merges and the registry publishes, and can take ten more minutes to reach installs.

### Adding a plugin

1. Create the folder with `paseo plugin init`, and give it a `BRIEFING.md` and an `OVERVIEW.md`.
2. Add it to `packages` in `release-please-config.json`. Leave `.release-please-manifest.json` alone: Release Please adds the plugin there with its first release.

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

3. Add an npm entry for it to `.github/dependabot.yml`, copying an existing one.
4. Add it to the Plugin list of both issue forms in `.github/ISSUE_TEMPLATE/`, as `Name (folder)`. The folder in parentheses is what labels an issue.
5. Give it a line in `.github/CODEOWNERS`.
6. Add it to the plugin table in `README.md` and to `CHANGELOG.md`.

`plugins.test.mjs` fails until every step is done. The first release pull request proposes `initial-version`.

## License

The plugins are licensed under [Apache-2.0](LICENSE). Under section 5 of that license, what you contribute is licensed the same way unless you say otherwise.
