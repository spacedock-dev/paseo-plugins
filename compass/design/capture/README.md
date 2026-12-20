# Capture the Compass panel

On 2026-12-14 we decided to run the offline capture tests in Compass CI and keep
screenshots manual. Run `node --test compass/design/capture/capture.test.mjs` from
the repository root with the Node version in `.nvmrc`. The tests check the demo
board, browser routing and filenames without installing the capture tools.

For screenshots, use Node 24.2 or newer and npm. From the repository root, install the capture tools once.

```sh
npm install --prefix compass/design/capture --no-save --no-package-lock @getpaseo/cli@0.21.1 playwright@1.66.0
compass/design/capture/node_modules/.bin/playwright install chromium
```

Capture one [example](../states.ts) by name or all 57 examples. The setup
examples include `not-installed`, `docker`, `second-host` and `multiple-boards`.
Use `codex-no-line` for missing departure evidence, `daily-cap-no-reset` for a
limit without a reset time and `keep-goal` to review a later message.
After Keep goal fails, compare `keep-at-limit` with `keep-at-limit-no-reset`.
Use `restart-checks` for the board's restart instruction and `first-pause`
for a paused first check with no step from the board.

```sh
node compass/design/capture/shots.mjs off
node compass/design/capture/shots.mjs all
node compass/design/capture/shots.mjs docker
```

Each state produces six PNGs in `compass/design/capture/shots/`. The names
include the state, theme (dark or light) and size. The example images use the
approved reference sizes. Desktop and narrow show a 392 or 320 px Explorer
at 1654 px high. Phone shows the full overlay at 390 × 900.
Git ignores the images. A failed capture leaves the previous set in place.
If the output folder is a link or a file, or an image name is taken by a link
or folder, the command stops before it starts Paseo and writes nothing.

For examples the harness copies the plugin into a temporary folder and
replaces `client/data.tsx` there with the [example selector](../data.tsx)
and its data. Each selection remounts the panel to clear local state.
The copy includes the shared RPC definitions used by the server.

Each run installs the local plugin in a temporary Paseo home with plugins enabled
and relay disabled. Paseo and a Node demo board listen on separate loopback ports.
The harness creates an empty Field Notes project and a Demo workspace there.
The daemon gets a temporary home directory and a Compass home with one empty
discovery record. The board answers `GET /api/health`. Add future demo responses
in [demo.mjs](demo.mjs). The gallery makes no board requests.

Playwright opens the bundled Paseo app in a fresh Chromium context for each size and theme.
Only the temporary daemon is reachable from the app. It cannot connect to
localhost port 6767. No real `~/.paseo`, `~/.compass`, board, browser profile or
session text is used. The harness stops both servers and removes the temporary
homes when the run finishes.

## Capture the workspace badge

```sh
node compass/design/capture/badge.mjs
```

This saves `badge-dark.png` and `badge-light.png` in the same folder, with the
same checks and the same all-or-nothing replacement. The run
creates four demo workspaces in the temporary Paseo home. Its capture copy
replaces the client entry with one that gives the shipped badge demo answers
in the shape of the pinned board answer. Expect Off course on
checkout-redesign, On track on search-filters, Out of date on invoice-retries
and no badge on docs-refresh or Demo. No agent or session starts.
