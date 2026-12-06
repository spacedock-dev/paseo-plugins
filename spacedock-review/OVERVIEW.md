Spacedock Review brings Spacedock Review into Paseo: a Review tab beside the chat lists your reviews and opens one to read and comment on, without leaving Paseo. Mermaid diagrams, tables and code render with Paseo's own Markdown, on desktop, web and phones. The tab follows Paseo's light or dark theme and carries Spacedock Review's yellow and mark.

## Home and navigation

- The Review tab opens on **Reviews**, its Home: the reviews this computer's `rr` device published, newest first, then the reviews you opened in Paseo. Search filters by title and file name; pasting a share link opens it.
- Every card, link and `/review` opens in the same Review tab. **Back** returns to where you were, **Home** shows the list and **Refresh** fetches again. The button at the right of the top bar opens the review in a second tab for reading side by side.

## Opening a review

- An agent calls the `spacedock_review_show` tool with a share link (or a Markdown file path, which it publishes first). A Spacedock Review card appears in the chat under the agent's reply, with **Open in panel** and **Open in browser**. Every agent gets the tool when it opens; Claude Code asks once before an agent uses it.

- When a chat message, from an agent or from you, contains a share link (`https://review.spacedock.md/r/...`), pressing the link opens the document in the side panel instead of the browser. An **Open review** card under the message does the same.
- Type `/review <share link>` in the composer to open one directly.
- Type `/review <file.md> [question]` to publish a Markdown file with `rr` and open it. A relative path is resolved from the workspace folder.
- Home's search box also takes a pasted share link.

## What it can do

- **Read**: the document, its question, version and the owner's decision state.
- **Comment**: press the speech bubble beside a passage, adjust the quote, write the comment and send it. Comments are sent as a guest reviewer under the name in "Comment as" (the Room's anonymous name until you change it). The name is self-declared and not verified.
- **See comments**: your own comments always. Every reviewer's comments and the owner's decision when this computer's `rr` device published the document.
- **Decide**: not inline. Spacedock Review accepts a decision only from a browser signed in to the owner's account, so **Decide in browser** opens the share link. The tab shows the decision once it is made.

## How it works

The daemon side of the plugin talks to the Review service over HTTPS. Home lists the device's reviews with `GET /api/briefings` and takes their titles from `rr`'s own publish records on this computer, so listing opens no Room. Opening a review enters the Room the way a browser does and keeps the Room session in `~/.local/state/paseo-spacedock-review/sessions.json` (mode 600), so reopening a review resumes the same reviewer instead of starting a new one. Reviews opened here are remembered in `opened.json` next to it. To list every comment it reads the `rr` device credential in `~/.local/state/subspace/relay/`. Credentials never leave the daemon and are never logged.

## Setup and limits

- Publishing and the full comment list need `rr` (subspace-relay-client) on the daemon host. Reading and commenting need only the share link.
- Requires Paseo 0.19.1 or later.
- Home lists only this computer's reviews. Reviews published from your other computers appear once Spacedock Review offers an account list to paired devices.
- Comments on a diagram or code block quote the heading above it.
- To make the link open the panel, the plugin draws messages that hold a review link itself. Paseo has no hook on link presses inside its own Markdown. Messages that also carry another plugin's ```ui or ```app blocks are left to that plugin: their review links open the browser, and `/review <link>` opens the panel.
- Document text, comments and names come from the Review service and are shown as data.

