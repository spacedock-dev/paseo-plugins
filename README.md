# paseo-plugins

Spacedock's plugins for [Paseo](https://paseo.sh).

| Plugin | Folder | What it does |
| --- | --- | --- |
| Spacedock Review | [`spacedock-review/`](spacedock-review/) | Read and comment on a Spacedock Review document in a Paseo side panel. Agents show a review card with the `spacedock_review_show` tool. |
| Compass | [`compass/`](compass/) | Follow a Claude Code or Codex session in Explorer, edit its goal and check progress. Listed in the [Paseo plugin registry](https://paseo.sh/plugins/spacedock-dev/compass). |

Each plugin's `OVERVIEW.md` covers what it needs, what it reads and where it sends data.

## Install

Install a plugin from this repository by its folder name:

```bash
paseo plugin install git:spacedock-dev/paseo-plugins:spacedock-review
paseo plugin install git:spacedock-dev/paseo-plugins:compass
```

Compass also needs the Compass dashboard running on the same computer as the Paseo daemon. See [`compass/OVERVIEW.md`](compass/OVERVIEW.md#setup).

Plugins are trusted code. The server half runs on the Paseo daemon's computer, and the client half runs inside the Paseo app.

## Getting help

- Found a bug, or want a feature? Open an issue with the [bug report or feature request form](https://github.com/spacedock-dev/paseo-plugins/issues/new/choose), which asks which plugin it is about.
- Found a security problem? Follow [SECURITY.md](SECURITY.md) and report it privately.
- A problem with Paseo itself belongs in [getpaseo/paseo](https://github.com/getpaseo/paseo/issues).

## What changed

Each plugin is released on its own, with its own changelog. [CHANGELOG.md](CHANGELOG.md) links them, and every release is on the [releases page](https://github.com/spacedock-dev/paseo-plugins/releases).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers working on a plugin, what CI checks, pull request conventions and how releases work. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[Apache-2.0](LICENSE).
