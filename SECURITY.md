# Security

## Reporting a problem

Please do not open a public issue for a security problem. Instead:

- Use [GitHub private vulnerability reporting](https://github.com/spacedock-dev/paseo-plugins/security/advisories/new), or
- Email dev@reccehq.com with a description and the steps to reproduce it.

Say which plugin and which release it affects, such as `compass-v0.1.0`. A fix ships as a new release of that plugin.

## What this covers

The code in this repository: each plugin, and the CI and release workflows. Some problems belong elsewhere:

- Paseo itself (the app, the daemon or the plugin API): [getpaseo/paseo](https://github.com/getpaseo/paseo).
- The Compass dashboard the Compass plugin reads from: [spacedock-dev/compass](https://github.com/spacedock-dev/compass/blob/main/SECURITY.md).

If you are not sure where a problem belongs, report it here and we will pass it on.

## How the plugins are built

A Paseo plugin is trusted code. Paseo does not sandbox it:

- The server half runs on the daemon's computer, with access to its files, processes, credentials and network.
- The client half runs inside the Paseo app, on desktop, web, iOS and Android.

So each plugin here keeps a narrow network surface:

- Every network request goes through the plugin's one request function, which refuses redirects. ESLint rejects `fetch` anywhere else.
- Compass sends requests only to `127.0.0.1`.
- Each plugin's `OVERVIEW.md` says what it reads, where it sends data and which model provider, if any, sees it.

The CI and release workflows pin each third-party action to a commit and run with read-only tokens except where a step must write. CI installs dependencies from each plugin's lockfile, without running their install scripts.
