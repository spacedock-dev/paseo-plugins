# Design history

Every version of the plugin's design is kept here, so nothing is lost when the look changes. Each version folder holds the same screens at the same widths, in light and dark:

`<screen>-<light|dark>-<narrow|wide>.png`

- **Screens:** `home` (Reviews list), `review` (a review open), `comment` (commenting on a passage), `card` (the chat card from `spacedock_review_show`).
- **Widths:** `narrow` is the side panel in a 1240 px window (about 460 px); `wide` is the panel in a 2400 px window (about 1040 px).

| Version | What changed |
|---|---|
| v0.0 | Pre-brand prototype. Its screenshots were whole-window captures of a real session, so they were not kept. |
| [v0.1](v0.1/) | Brand base: Spacedock Review mark and accent on Paseo's theme, one shared tab |
| [v0.2](v0.2/) | Roomier layout: spacing scale, 720 reading column, taller rows and bars |
| [v0.3](v0.3/) | Facts row (version, revision, sent) and link notices, as in Review Web; listing screenshots |

Every screenshot shows a made-up demo review ("Offline sync for Field Notes") and demo titles, never a real one, and only the Review panel or the chat card, never the rest of Paseo.

## Capturing a version

`capture/` drives the Paseo web app bundled with the local daemon in headless Chromium (Playwright) and screenshots the panel:

```sh
PASEO_AGENT_URL=http://localhost:6767/h/<server>/agent/<agent> design/capture/shots-all.sh design/v0.3
```

- It needs a running Paseo daemon on `localhost:6767` with this plugin installed, and Playwright with its Chromium (`npm i --no-save playwright`, then `npx playwright install chromium`).
- `PASEO_AGENT_URL` is the page of an agent whose chat holds a Spacedock Review card (any agent that called `spacedock_review_show` once, with any share link). Its workspace must not be archived: an archived workspace opens with no chat, and the capture stops with that message.
- `capture/demo.mjs` answers the plugin's calls (`review.home`, `review.open`, `review.comment`) with the demo review and rewrites every Review card in the chat to it, so nothing from a real review reaches the screenshots and nothing is sent to the Review service.
- Each run uses a fresh browser profile and clips to the panel or the card.
