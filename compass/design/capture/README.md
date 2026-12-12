# Capture the Compass panel

Use Node 24.2 or newer and npm. From the repository root, install the capture tools once.

```sh
npm install --prefix compass/design/capture --no-save --no-package-lock @getpaseo/cli@0.21.1 playwright@1.66.0
compass/design/capture/node_modules/.bin/playwright install chromium
```

Capture the working tree, including uncommitted panel edits.

```sh
node compass/design/capture/shots.mjs placeholder
```

Open `compass/design/capture/shots/` to compare the six PNGs. Each name includes the
state, theme (dark or light) and size. Desktop shows a 520 px Explorer. Narrow shows
Explorer at 320 px. Phone shows the full overlay at 390 × 844. Git ignores the
images. A failed capture leaves the previous set in place.

Each run installs the local plugin in a temporary Paseo home with plugins enabled
and relay disabled. Paseo and a Node demo board listen on separate loopback ports.
The harness creates an empty Field Notes project and a Demo workspace there.
The daemon gets a temporary home directory and a Compass home with one empty
discovery record. The board answers `GET /api/health`. Add future demo responses
in [demo.mjs](demo.mjs). The placeholder makes no board requests.

Playwright opens the bundled Paseo app in a fresh Chromium context for each image.
Only the temporary daemon is reachable from the app. It cannot connect to
localhost port 6767. No real `~/.paseo`, `~/.compass`, board, browser profile or
session text is used. The harness stops both servers and removes the temporary
homes when the run finishes.

Run `node --test compass/design/capture/capture.test.mjs` to check the demo board,
browser routing and filenames without starting Paseo.
