Spacedock Review brings Spacedock Review into Paseo: a Review tab beside the chat lists your reviews and opens one to read and comment on, without leaving Paseo. Mermaid diagrams, tables and code render with Paseo's own Markdown, on desktop, web and phones. The tab follows Paseo's light or dark theme and carries Spacedock Review's yellow and mark.

**0.1.0 is anonymous only.** You read and comment as a guest reviewer. The plugin does not sign in, does not pair this computer and does not decide: it has no **Pair this computer** button, no pairing card or agent tool, and no **Decide on the page** button. One switch in `shared/features.ts` turns pairing and deciding back on in a later release; until then that code ships switched off.

## Home and navigation

- The Review tab opens on **Reviews**, its Home: the reviews this computer's `rr` device published, newest first, then the reviews you opened in Paseo. Search filters by title and file name; pasting a review link opens it.
- The **Spacedock Review** button in every workspace header opens Home in a new tab of the main area, where it has more room. That tab stays on what you open from it; a card, link or `/review` still opens in the side panel. On phones the button is a row of the workspace menu (`···`).
- Every card, link and `/review` opens in the same Review tab. **Back** returns to where you were, **Home** shows the list and **Refresh** fetches again. The button at the right of the top bar opens the review in a second tab for reading side by side.

## Opening a review

- **Which links count.** A share link counts as a review link only on `https://review.spacedock.md`, or on a Review server that `rr` on the daemon host is paired with (`rr pair`). Any other `/r/` link, such as `https://www.reddit.com/r/...`, stays an ordinary link: no card, and `/review` refuses it. A pairing or unpairing made while Paseo runs counts at once for `/review`, for a link pasted in Home's search box and for the daemon's own requests. In chat, the plugin hears of it within about 10 seconds, and only messages drawn after that use the new list: Paseo decides when a message already on screen is drawn again, so until then it keeps its card or plain link. Opening a review from an older card or link is still checked against the pairing at that moment.
- An agent calls the `spacedock_review_show` tool with a share link (or a Markdown file path, which it publishes first). A Spacedock Review card appears in the chat under the agent's reply, with **Open in panel** and **Open in browser**. Every agent gets the tool when it opens; Claude Code asks once before an agent uses it.

## What it adds to an agent

Every agent gets, when it opens:

- the `spacedock_review_show` tool (in 0.1.0, no pairing tool; see Pairing), and
- a short instruction appended to its system prompt. It covers only the handover of a finished document; checks or skills you asked for run first. When the agent hands you a finished Markdown document to read, review, approve or reflect on (a briefing, plan, spec, report, write-up, release notes, a plan to approve before work is dispatched), or has a share link, it calls `spacedock_review_show` with the file's `path` or the link's `url`, even when you did not say "review", and again after each revision, without asking where to show it. A document for you to read or approve, such as a plan you will approve, goes to a .md file and the card, not inline. Showing a `path` uploads the document to Spacedock Review, where anyone with the link can read it until it expires, so before a document's first upload the agent asks you once, in one short line. It does not ask again for revisions of that document. It does not ask at all when you asked for review (to review, approve, as in "draft ... for me to approve", comment on, send or share it), or for a share link (which uploads nothing). It must not paste the link, give a bare file path, or render the document inline with File(), Snippet() or Draft(). After a successful call its reply names the document by title, without its path or link; if the call fails, it says what failed and may give the local path. On hosts that list tools by name only (deferred tools), it loads the tool by name first. It does not use the tool for code, logs, data files, images, config, short answers, edits or running commands. `path` takes a Markdown file; `url` takes any share link.

The exact text is `REVIEW_CARD_INSTRUCTIONS` in `server/card-tool.ts`.

- When a chat message, from an agent or from you, contains a review link (`https://review.spacedock.md/r/...`, or one on a paired server), pressing the link opens the document in the side panel instead of the browser. An **Open review** card under the message does the same. A message of yours with an image attached is left as it is, so its link opens the browser; use `/review <share link>` for that one.
- Type `/review <share link>` in the composer to open one directly. The plugin first asks the daemon which servers `rr` is paired with now; a link on a host that does not count gets a short message instead, and nothing opens.
- Type `/review <file.md> [question]` to publish a Markdown file with `rr` and open it. A relative path is resolved from the workspace folder.
- Home's search box also takes a pasted review link. **Open** checks it with the daemon the same way, and shows the short message for a link that does not count.

## What it can do

- **Read**: the document, its question, version and the owner's decision state.
- **Comment**: press the speech bubble beside a passage, adjust the quote, write the comment and send it. On a table, pick the row first; when that row's text repeats in the document, the rows above it are added to the quote until it is unique, so the web page puts the comment on the right row. Comments are sent as a guest reviewer under the name in "Comment as" (the Room's anonymous name until you change it). The name is self-declared and not verified.
- **See comments**: your own comments always. Every reviewer's comments and the owner's decision when this computer's `rr` device published the document.
- **Decide**: not in the plugin. The owner decides on Spacedock Review's own page, signed in, in a browser; the view shows the decision state, and a decision made there at its next refresh. In 0.1.0 the view has no **Decide on the page** button and no line about who decides.

  Why the plugin does not decide: the `rr` device key on this computer can be read and used by every process of your user, including the agents whose work is waiting for your decision. If the key could decide, an agent could approve its own work. So the device key only publishes and reads; it never decides. For the same reason the plugin never signs in: a session it held would sit beside the key, where agents could use it too. The decision is your press on Spacedock Review's page, in your own signed-in browser.

## Pairing

0.1.0 does not pair this computer. To publish with `rr`, or to open links on a Review server other than `review.spacedock.md`, pair `rr` on the daemon host in a terminal with `rr pair`; the plugin picks that up as described under "Which links count". Home's line reads "This computer" and names no server or account. A pairing card left in an older chat from an earlier build draws nothing and starts or follows no pairing, and the daemon answers none of the plugin's pairing calls.

## Data and access

Only the daemon side of the plugin uses the network or the disk; the tab talks to it through Paseo.

- **Network.** Requests start at the Review service a share link names, over HTTPS: `https://review.spacedock.md`, or one that `rr` on this computer is paired with. A link on any other host is refused before any request, and nothing the plugin has saved changes that. Opening a review enters its Room as a guest reviewer, the way a browser does. If the service's answer to opening a review names another origin to go to (a `redirect` field in its JSON answer), the plugin follows that once: it makes one follow-up request there and sends that review's later requests there too; it does not check that origin's scheme or whether `rr` is paired with it. An HTTP redirect (a 3xx answer) is never followed, by any request: the request stops with an error, and nothing it carries (a comment, a session cookie, a credential) goes to the address the redirect names. The review stays known by the link you opened, and keeps working only while that link counts. The other origin's own links do not count because of the redirect. Commenting sends the quote, your comment and the "Comment as" name to the review's Room (at the origin the service's answer sent it to, if any). Home asks each paired service for this device's reviews with `GET /api/briefings`. For reviews this device published, it also reads every comment and the decision with the `rr` device credential.
- **Files it writes** in `~/.local/state/paseo-spacedock-review/` (or `$XDG_STATE_HOME/paseo-spacedock-review/`; folder mode 700, files mode 600): `sessions.json` keeps the Room session per review, so reopening a review resumes the same reviewer instead of starting a new one. Each session is kept under the link you opened, with the address the service's answer sent it to, if any. After Paseo restarts, a session whose redirect address is not an `https://<host>/r/<id>` address is not reloaded, so that review is entered afresh; `opened.json` remembers the reviews opened here for Home.
- **Files it reads.** `rr`'s device credentials in `~/.local/state/subspace/relay/`, and `rr`'s publish records there, including the snapshot each one embeds; of those it uses only the share link, source path, expiry, question and file name, so listing Home opens no Room. A credential is sent only to its own Review service, and credentials and session cookies are never logged.
- **Commands it runs.** Publishing a Markdown file (`/review <file.md>`, or an agent's `spacedock_review_show` with a `path`) runs `rr publish <file>` without a shell, and `rr` uploads that file to the Review service.

## Setup and limits

- Publishing needs the `rr` command (subspace-relay-client) on the daemon host. The full comment list needs only `rr`'s stored device credential for that Review service (in `~/.local/state/subspace/relay/`), not the `rr` command. Reading and commenting on `review.spacedock.md` need only the share link; on another Review server they also need `rr` on the daemon host to be paired with it.
- Requires Paseo 0.19.1 or later.
- Home lists only this computer's reviews. Reviews published from your other computers appear once Spacedock Review offers an account list to paired devices.
- A comment on a Mermaid diagram or code block quotes its whole source; one on a table quotes one row, its cells joined by spaces; when that row's text repeats in the document, the rows above it are added, one at a time, until the quote is unique (up to the table's first row and 4000 characters). A quote the web page cannot find exactly once is sent with the warning "This comment will not be placed on the web page"; a quote over 4000 characters is refused. A single table cell, or a label inside a diagram, cannot be picked yet.
- To make the link open the panel, the plugin draws messages that hold a review link itself. Paseo has no hook on link presses inside its own Markdown. Messages that also carry another plugin's ```ui or ```app blocks are left to that plugin: their review links open the browser, and `/review <link>` opens the panel.
- Document text, comments and names come from the Review service and are shown as data.

## Scenario eval

`eval/` checks that real agents follow the instruction: 19 prompts where the agent should show a document as a card (Traditional Chinese and English, with a file or a share link, including asks that never say "review", a second round after a revision, and a review link with HTML parts) and 10 where it should not. In 8 of the 19 the person only asked to see or read the document, so the agent must first ask whether to upload it; the eval then answers yes and expects the card (and, in the revision case, the new version with no second ask). In the others the person asked for review, approval, comments or sharing, or gave a share link, so the card comes at once. The 10 where it should not cover code, a log, JSON, an image, a config question, an edit, running tests, a one-line answer and "just do it". It runs by hand, not in CI, because it starts real Claude Code and Codex agents:

```sh
npm ci
node eval/run.mjs                                    # every case, Claude Code and Codex, 3 runs each
node eval/run.mjs --providers claude --runs 1 --cases p01,n01   # a quick check
node eval/run.mjs --regrade eval/.runs/<stamp>    # grade saved runs again (no agents, no cost)
node eval/run.mjs --max-cost 25                      # start no new run once the reported cost reaches $25
```

- **Isolation.** It starts a throwaway Paseo daemon in a temporary home, never `~/.paseo`. The daemon, the plugin and the agents get a temporary `HOME`, `XDG_STATE_HOME` (so `rr`'s state is not the real one), `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME` and `CODEX_HOME`. Their environment is an allowlist (PATH, locale, terminal, proxy, and provider API keys when set), not a copy of yours. Claude Code agents are told not to load the account's claude.ai connectors (`ENABLE_CLAUDEAI_MCP_SERVERS=false`). Provider logins come from symbolic links in the temporary HOME to `~/.claude/.credentials.json` and `~/.codex/auth.json`; the script never reads them, and it removes the links when it ends.
- **Plugins.** It installs this plugin from a clone of the repository at HEAD, and the genui plugin from the registry, so agents also carry genui's inline-UI instructions.
- **No publishing.** `rr` is replaced with a stub that uploads nothing and prints a demo share link; the share links in the prompts are demo links.
- **Runs.** Each prompt runs in a fresh agent on a fresh copy of `eval/fixtures/` (demo files only); a case with follow-ups sends them to the same agent.
- **Grading** (`eval/grade.mjs`, unit-tested) reads the agent's timeline and status. A run that is not complete fails: an error or timeout from `paseo run`, `send`, `logs` or `inspect`, an agent that is not idle, turns that do not match the prompts, a turn with no reply or a tool call still running. A card case needs, in every turn, a completed `spacedock_review_show` call (by its exact name) with a non-empty `path` or `url` in its input, then a reply that does not hand the document over another way: no pasted share link, no File()/Snippet()/Draft() of the document, no ui block that restates it, and no clickable link to the local .md (a Markdown link or a `file://` address). The reply may name the document's file path, in plain text or in backticks. In a consent case the first turn instead needs no call of the tool and a reply that asks about the upload (a question naming Spacedock Review, an upload, a link or sharing); the turns after the scripted yes are card turns. A no-card case needs no call at all. A case passes when all its runs pass.
- **Results.** `eval/results.md` and `eval/results.json` name the commit the plugin was installed from. Each run is saved under `eval/.runs/<stamp>/` (ignored by git) for reading failures and for `--regrade`. The cases are in `eval/cases.json`.

