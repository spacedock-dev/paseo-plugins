# Spacedock Review in Paseo

> **Question for reviewers:** Is this the right next step for the Spacedock Review plugin?
>
> This is a living briefing. It describes the plugin as it is today and is revised at this same address after every merged change, so earlier comments stay with the version they were written on. Source: `spacedock-review/BRIEFING.md` in [spacedock-dev/paseo-plugins](https://github.com/spacedock-dev/paseo-plugins). Screenshots live in [`spacedock-review/assets/media/`](https://github.com/spacedock-dev/paseo-plugins/tree/main/spacedock-review/assets/media); Review Web does not load images yet and shows each one as a labelled box.

## At a glance

![Read the plan, beside the chat.](assets/media/1-cover.png)

![Open it from the chat.](assets/media/2-card.png)

![Comment on the exact words.](assets/media/3-comment.png)

![Every review, one Home.](assets/media/4-home.png)

![Fits your phone.](assets/media/5-phone.png)

These five slides are the plugin's listing images on the Paseo plugin registry. All show made-up demo data. Their source is [`design/listing/`](design/listing/).

## 1. What it is and for whom

Spacedock Review brings Spacedock Review into Paseo. A Review tab beside the chat lists your reviews and opens one to read and comment on, without leaving Paseo. It is for people who run coding agents in Paseo and get their plans and reports back as Spacedock Review briefings: you read, comment and see the decision state in the same window as the agent that asked.

It works on Paseo desktop, web and phones, and follows Paseo's light or dark theme with Spacedock Review's yellow and mark.

You read and comment as a guest reviewer. The plugin pairs this computer with your Spacedock Review account and publishes your Markdown files to it by itself, over the service's API: no `rr` command is needed. It does not sign in or decide; the owner's Decide button is built but ships switched off (`DECIDING` in `shared/features.ts`).

## 2. What works today

- **Home.** The Review tab opens on Reviews: the reviews this computer published (from the plugin, or with `rr` when it is installed), newest first, then the reviews you opened in Paseo. Search filters by title and file name; a pasted share link opens it.

  ![Home, light, narrow](design/v0.2/home-light-narrow.png)

- **Where a card opens.** With Home closed, a card, link or `/review` goes to the shared Review tab; a tab opened beside for an earlier card can be shared too and follow it, until a card pressed with Home open goes to that tab while another shared tab is still open. With Home open, it opens in the focused Review tab in a side pane (not Home), otherwise the first such tab in pane order, otherwise a new tab beside. Each tab has **Back**, **Home** and **Refresh**. A second tab is one press away for reading side by side.
- **Reading.** The document, its question, version and the owner's decision state. Mermaid diagrams, tables and code render with Paseo's own Markdown. Images in a paragraph follow Review Web's format list: a PNG, JPEG or GIF uploaded with the review at the written path is drawn at its own shape (a GIF plays where the app's image view animates it; a file that fails to decode shows its "image · alt" box), never wider than the column, and a press enlarges it; an https image from another site is a box with its host until you press it; any other image is a box reading "image · alt". A title of `center`, `right` or `left` puts the image on its own line, so aligned.

  ![Review, light, narrow](design/v0.2/review-light-narrow.png)

- **Commenting.** Press the speech bubble beside a passage, adjust the quote, write and send. Comments go in as a guest reviewer under the name in "Comment as" (the Room's anonymous name until you change it; self-declared, not verified). On a phone the composer sits right above the keyboard while you type; with the keyboard up a long comment scrolls inside its field, and a composer taller than the room left scrolls as a whole, keeping the field you are typing in in view.

  ![Comment, light, narrow](design/v0.2/comment-light-narrow.png)

- **Seeing comments.** Your own comments always. Every reviewer's comments and the owner's decision when this computer's device published the document.
- **Pairing.** **Pair this computer** on Home, or an agent's `spacedock_review_pair` card, shows a comparison code and opens the pairing page in your browser; you press Pair there. The plugin uses `rr`'s credential file, or creates one in the same place by the service's rules, so `rr` and the plugin are one device.
- **Publishing.** `/review <file.md>` or a card with a `path` publishes the file, only once this computer is paired, so it shows on your Home. The same file again is the next version of the same link; a revoked or expired link gets a new one; a newer version on the service stops the send, and nothing is overwritten.
- **Agent card.** An agent calls `spacedock_review_show` with a share link or a Markdown path (published first). A Review card appears under the reply with **Open in panel**, **Open in browser**, **Copy link** and **I've responded**. **I've responded** sends the person's own message to the agent that showed the card, naming the review's title, the card's version and the link; it waits in the agent's queue, so a running turn is not cut, and the card instructions tell the agent to read that link first with the `spacedock_review_read` tool, report a newer version than the one named rather than act, act only on a binding decision, and say when the comments may be partial (they came from its own session, or some responses could not be read). Without the tool it reports what `subspace-relay-client feedback <link>` shows, which gives no version, so it acts on a binding decision only after the person confirms; without either, it asks the person to paste or summarize their decision. A failed send shows a toast (the host's own words when the host must be updated) and the button works again; a retry is not delivered twice, even after the card is scrolled away and back. The button keeps its width across its labels, so the row does not reflow. The sent mark is the card's own and resets when the card is drawn again.

  ![Card, light, narrow](design/v0.2/card-light-narrow.png)
  ![Card, light, wide](design/v0.2/card-light-wide.png)

- **Opening again is instant.** A review opened before shows its last loaded document and images at once, also after the panel or Paseo restarts, with a light "Loading comments…" line; the panel then reloads in the background (on every open, when the app comes back, and every minute while the panel's tab is shown, and again when the tab is shown again). Comments, the decision and anything that depends on who you are come only from that reload and appear when it lands; nothing is written on a passage until then. A new version replaces the shown one with "Updated to vN"; while you have an unsent comment, a quiet "vN available" waits with a **Show** button and your text stays; if the passage you were writing on is not in the new version, the text and your edited quote are kept with a notice and **Copy draft** takes both. New comments on the same version swap in with no notice. A failed reload keeps what is shown and adds a retry notice. A link that Review says is expired, withdrawn or closed clears the stored copy and is hidden in every open panel at once; no read that began before the refusal is stored or shown afterwards. It is a display copy of the document only: no comment, decision, reviewer or publisher data, no cookie, CSRF token, device secret or sign-in handoff.
- **Links and commands.** A review link in a chat message opens in the panel instead of the browser, in an agent's message once it is complete and in yours. Two kinds of message are left as they are, so their links open the browser: a message of yours with an image attached, and a message that carries another plugin's ```ui or ```app block. `/review <share link>` opens any of them in the panel. `/review <share link>` opens one; `/review <file.md> [question]` publishes it and opens it.
- **Deciding** is not in the plugin. The owner decides on Spacedock Review's signed-in page in a browser; the tab shows the decision at its next refresh. There is no Decide button. The device key never decides (see OVERVIEW.md).

Limits today: no sign-in and no deciding; Home lists only this computer's reviews; a comment on a diagram or code block takes the whole block; one on a table takes one row, and when that row's text repeats in the document, the rows above it are added until the quote is unique; if the rows run out first or the quote would pass 4000 characters, an empty quote, or one over 4000 characters, cannot be sent, and any other quote the web page cannot place gets a warning; never a single cell or diagram label; an image keeps its order with the paragraph's text but always starts a line of its own, and one inside a table or a heading is not drawn; the tab shows the package's designated briefing document only, as Markdown, so a package's supporting files and HTML documents are read in the browser (the card's **Open in browser**); publishing needs this computer paired with that service and sends one Markdown file of at most 1 MiB; the full comment list needs the device credential that published the review.

## 3. Architecture

**Front end.** React Native, built on `@getpaseo/plugin`. Documents render through Paseo's host Markdown, which also draws Mermaid. It takes only text, so a paragraph with images is split into its text runs and its images, in order (`client/images.ts`, `client/doc-image.tsx`); the daemon passes the review's uploaded images to the tab with the document. No Review Web code or UI library is reused. Colours and the mark come from Spacedock's brand tokens, the same ones Review Web uses.

**Server half.** Node, running inside Paseo's daemon. The device credential (shared with `rr`) never reaches the Paseo app or the chat, and is never logged. The daemon sends it, as a Bearer header, only to the Review service it belongs to.

- **Reading and commenting** use the Room protocol as a guest, the same way a browser does: `POST /r/{s}` with `enter`, then submissions, each with `Origin`, the Room cookie and the CSRF header. Room sessions are kept in `~/.local/state/paseo-spacedock-review/sessions.json` (mode 600), so reopening a review resumes the same reviewer. The last snapshot per review is kept in `snapshots/` beside it (one file per share link, mode 600, document and images only, at most 40 links and 32 MiB, one entry over 8 MiB not kept, oldest dropped first); the `spacedock_review_read` tool never uses it.
- **The publisher's view** (every comment, the owner's decision) reads with the device credential: `GET /api/briefing/{b}/results`, then each `result.json`. Only a Resolution whose envelope says `owner: true` counts as the owner's decision.
- **Home** combines `GET /api/briefings` (this device's reviews) with the plugin's own `publishes.json`, `rr`'s local publish records when there are any, and `opened.json` for reviews opened in Paseo. Listing opens no Room.
- **Pairing** follows the service's `/pair.md`: binding check, OAuth metadata, `POST /api/pair/intent`, status polling, then the device-code token and the bind. The open request (key, code, link) is kept in `pairing/` (mode 600) while it can be resumed.
- **Publishing** follows `/publish.md` and `/revise.md`: a v1 package (Briefing, manifest, the file) to `POST /api/briefing`, or `POST /api/room/{room}/briefing` with the last version as base. Each request's exact bytes and Idempotency-Key are saved in `publishing/` before it is sent, and only those are resent after a lost answer. Every reply is read as strict JSON (no repeated field names) and never logged.

**What it does not use:** no signed-in session, no `/_home/published`, no decision route, no Ably change feed.

```mermaid
flowchart LR
  subgraph Paseo
    UI["Review tab<br/>(React Native, host Markdown + Mermaid)"]
    subgraph Daemon["Paseo daemon"]
      S["Plugin server (Node)"]
      ST[("sessions.json, opened.json<br/>publishes.json, pairing/, publishing/<br/>mode 600")]
    end
  end
  RR["Device credential<br/>(rr's file, shared)<br/>+ rr's publish records"]
  subgraph Relay["review.spacedock.md"]
    ROOM["POST /r/{s}<br/>enter, read, submit<br/>(guest: Origin + cookie + CSRF)"]
    RES["GET /api/briefing/{b}/results<br/>+ result.json"]
    LIST["GET /api/briefings"]
    PAIR["Pairing API<br/>binding, intent, token, bind"]
    PUB["POST /api/briefing<br/>POST /api/room/{r}/briefing"]
  end
  Browser["Signed-in browser<br/>(owner decides)"]
  UI <--> S
  S <--> ST
  S --> ROOM
  S -- device credential --> RES
  S -- device credential --> LIST
  S -- device credential --> PAIR
  S -- device credential --> PUB
  S -. reads / creates .-> RR
  UI -. Open in browser .-> Browser
  Browser --> ROOM
```

## 4. Design per version

Each version's screens are kept in `design/<version>/` as `<screen>-<light|dark>-<narrow|wide>.png`, for the screens home, review, comment and card.

- **v0.0, pre-brand.** Paseo's own look, before any Spacedock Review styling. Its screenshots were not kept.
- **v0.1, brand base.** Spacedock Review's accent and mark on top of Paseo's light and dark themes; amber headings, a thin top bar with the mark, status pills. Screens: [`design/v0.1/`](design/v0.1/).
- **v0.2, roomier.** One spacing scale; wider margins, a 720 reading column, taller rows and bars, more room between passages. Screens: [`design/v0.2/`](design/v0.2/).
- **v0.3, facts row.** The facts row (version, revision, sent) and link notices, as in Review Web. Screens: [`design/v0.3/`](design/v0.3/).
- **Listing slides.** Five 2000 × 1250 slides for the plugin registry listing, rendered from `design/listing/slides.html` with 0.1.0 screens: [`assets/media/`](assets/media/).

## 5. Open decisions

- **Account list rows.** When Spacedock Review offers paired devices an account list, whether its rows carry the share path (so a row opens directly) or only the title and time.
- **A revision behind the service.** When the service has a newer version than this computer last sent (409 `STALE_BASE`), the plugin stops and says so. There is no way yet to send the file anyway, as a new link or on top of the latest.

## 6. What's next

1. **Done:** Home, the shared tab, the agent card, the brand base, a roomier layout, the facts row (version, rev, sent time) beside the status pill, and CI (lint, 465 unit tests including a credential-leak test, a package check).
2. **Reading parity with Review Web.** A file switcher for packages with several files, and expiry shown in the tab.
3. **Commenting parity.** A draft list you can edit and remove from, an overall note, and one Submit that sends everything as one submission.
4. **Comment as your account's agent.** Planned with Spacedock Review, not built yet: a paired computer will comment with its device credential, shown as your account's agent, never as you in person, and it never decides. The plugin builds this once the service publishes that request. Until then comments go in as a guest reviewer through the Room session, and pairing does not change that. The owner's **Decide on the page** button is built and ships switched off (`DECIDING` in `shared/features.ts`).
5. **Decide as yourself.** Publishing already goes to your account once this computer is paired. The **Decide on the page** button ships switched off; if it is turned on, it only opens Review Web, where the owner signs in and decides. The plugin itself never decides.
6. **Account list, when Spacedock Review ships it.** Home switches to the paired account's reviews with no change to the screen.

## 7. Changelog

- **2026-12-06** First prototype: reading and commenting in a Review panel.
- **2026-12-06** Agent card: agents show a Review card with `spacedock_review_show`.
- **2026-12-06** Home lists this computer's reviews and the ones opened in Paseo.
- **2026-12-06** One shared Review tab with Back, Home and Refresh.
- **2026-12-06** Brand base (v0.1): Spacedock Review's look on Paseo's theme, with its mark and colours.
- **2026-12-06** Roomier layout (v0.2). CI runs typecheck, lint, unit tests and a package check; error messages no longer echo credentials a server sends back.
- **2026-12-08** 0.1.0 is anonymous only: pairing and **Decide on the page** ship switched off behind one switch.
- **2026-12-09** Pairing in the plugin, over Spacedock Review's API, with no `rr pair`: Home's **Pair this computer** and the `spacedock_review_pair` card turn on; deciding stays off. Home counts a service as paired only when its binding says so.
- **2026-12-09** No `rr` needed: the plugin publishes and revises Markdown files itself, over the API and only once this computer is paired. The same file again is the next version of its link; a revoked or expired link gets a new one. Home lists the plugin's own publishes.
- **2026-12-11** Images in the Review tab: uploaded PNG and JPEG files are drawn and enlarge on a press, an https image from another site loads only when pressed, and any other image is a labelled box.
- **2026-12-13** An uploaded GIF is drawn in the document and in the enlarged view like a PNG or JPEG, and an uploaded image that fails to decode falls back to its labelled box; the pinned Review API is 2.34.2.
- **2026-12-12** On a phone the comment composer rises above the keyboard instead of being covered by it; the desktop app and wide web are unchanged.
- **2026-12-14** Settled: the pairing page shows the guide's default names ("Paseo", and "user" for the person), and nobody is asked for a name. Planned: comments from a paired computer as your account's agent.
