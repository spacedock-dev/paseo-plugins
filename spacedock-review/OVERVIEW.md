Spacedock Review brings Spacedock Review into Paseo: a Review tab beside the chat lists your reviews and opens one to read and comment on, without leaving Paseo. Mermaid diagrams, tables and code render with Paseo's own Markdown, on desktop, web and phones. The tab follows Paseo's light or dark theme and carries Spacedock Review's yellow and mark.

## Home and navigation

- The Review tab opens on **Reviews**, its Home: the reviews this computer's `rr` device published, newest first, then the reviews you opened in Paseo. Search filters by title and file name; pasting a review link opens it.
- The **Spacedock Review** button in every workspace header opens Home in a new tab of the main area, where it has more room. That tab stays on what you open from it; a card, link or `/review` still opens in the side panel. On phones the button is a row of the workspace menu (`···`).
- Every card, link and `/review` opens in the same Review tab. **Back** returns to where you were, **Home** shows the list and **Refresh** fetches again. The button at the right of the top bar opens the review in a second tab for reading side by side.

## Opening a review

- **Which links count.** A share link counts as a review link only on `https://review.spacedock.md`, or on a Review server that `rr` on the daemon host is paired with (`rr pair`). Any other `/r/` link, such as `https://www.reddit.com/r/...`, stays an ordinary link: no card, and `/review` refuses it. A pairing or unpairing made while Paseo runs counts at once for `/review`, for a link pasted in Home's search box and for the daemon's own requests. In chat, the plugin hears of it within about 10 seconds, and only messages drawn after that use the new list: Paseo decides when a message already on screen is drawn again, so until then it keeps its card or plain link. Opening a review from an older card or link is still checked against the pairing at that moment.
- An agent calls the `spacedock_review_show` tool with a share link (or a Markdown file path, which it publishes first). A Spacedock Review card appears in the chat under the agent's reply, with **Open in panel** and **Open in browser**. Every agent gets the tool when it opens; Claude Code asks once before an agent uses it.

- When a chat message, from an agent or from you, contains a review link (`https://review.spacedock.md/r/...`, or one on a paired server), pressing the link opens the document in the side panel instead of the browser. An **Open review** card under the message does the same. A message of yours with an image attached is left as it is, so its link opens the browser; use `/review <share link>` for that one.
- Type `/review <share link>` in the composer to open one directly. The plugin first asks the daemon which servers `rr` is paired with now; a link on a host that does not count gets a short message instead, and nothing opens.
- Type `/review <file.md> [question]` to publish a Markdown file with `rr` and open it. A relative path is resolved from the workspace folder.
- Home's search box also takes a pasted review link. **Open** checks it with the daemon the same way, and shows the short message for a link that does not count.

## What it can do

- **Read**: the document, its question, version and the owner's decision state.
- **Comment**: press the speech bubble beside a passage, adjust the quote, write the comment and send it. Comments are sent as a guest reviewer under the name in "Comment as" (the Room's anonymous name until you change it). The name is self-declared and not verified.
- **See comments**: your own comments always. Every reviewer's comments and the owner's decision when this computer's `rr` device published the document.
- **Decide**: on the signed-in page, never in the plugin. When this computer's `rr` device published the review, the view shows one button, **Decide on the page**. It opens the owner's decision link (the share link plus `#decide`) in your browser, where Spacedock Review opens its Finish step with nothing chosen. You pick the decision and type the reason there, signed in as the owner. After you decide, the view shows the decision at its next refresh. Anyone else sees "Only the owner decides; pair this computer to decide here." instead of a button.

  Why the plugin does not decide: the `rr` device key on this computer can be read and used by every process of your user, including the agents whose work is waiting for your decision. If the key could decide, an agent could approve its own work. So the device key only publishes and reads; it never decides. For the same reason the plugin never signs in: a session it held would sit beside the key, where agents could use it too. The decision is your press on Spacedock Review's page, in your own signed-in browser.

## Data and access

Only the daemon side of the plugin uses the network or the disk; the tab talks to it through Paseo.

- **Network.** Requests start at the Review service a share link names, over HTTPS: `https://review.spacedock.md`, or one that `rr` on this computer is paired with. A link on any other host is refused before any request, and nothing the plugin has saved changes that. Opening a review enters its Room as a guest reviewer, the way a browser does. If the service's answer to opening a review names another origin to go to (a `redirect` field in its JSON answer), the plugin follows that once: it makes one follow-up request there and sends that review's later requests there too; it does not check that origin's scheme or whether `rr` is paired with it. An HTTP redirect (a 3xx answer) is never followed, by any request: the request stops with an error, and nothing it carries (a comment, a session cookie, a credential) goes to the address the redirect names. The review stays known by the link you opened, and keeps working only while that link counts. The other origin's own links do not count because of the redirect. Commenting sends the quote, your comment and the "Comment as" name to the review's Room (at the origin the service's answer sent it to, if any). Home asks each paired service for this device's reviews with `GET /api/briefings`. For reviews this device published, it also reads every comment and the decision with the `rr` device credential.
- **Files it writes** in `~/.local/state/paseo-spacedock-review/` (or `$XDG_STATE_HOME/paseo-spacedock-review/`; folder mode 700, files mode 600): `sessions.json` keeps the Room session per review, so reopening a review resumes the same reviewer instead of starting a new one. Each session is kept under the link you opened, with the address the service's answer sent it to, if any. After Paseo restarts, a session whose redirect address is not an `https://<host>/r/<id>` address is not reloaded, so that review is entered afresh; `opened.json` remembers the reviews opened here for Home.
- **Files it reads.** `rr`'s device credentials in `~/.local/state/subspace/relay/`, and `rr`'s publish records there, including the snapshot each one embeds; of those it uses only the share link, source path, expiry, question and file name, so listing Home opens no Room. A credential is sent only to its own Review service, and credentials and session cookies are never logged.
- **Commands it runs.** Publishing a Markdown file (`/review <file.md>`, or an agent's `spacedock_review_show` with a `path`) runs `rr publish <file>` without a shell, and `rr` uploads that file to the Review service.

## Setup and limits

- Publishing and the full comment list need `rr` (subspace-relay-client) on the daemon host. Reading and commenting on `review.spacedock.md` need only the share link; on another Review server they also need `rr` on the daemon host to be paired with it.
- Requires Paseo 0.19.1 or later.
- Home lists only this computer's reviews. Reviews published from your other computers appear once Spacedock Review offers an account list to paired devices.
- Comments on a diagram or code block quote the heading above it.
- To make the link open the panel, the plugin draws messages that hold a review link itself. Paseo has no hook on link presses inside its own Markdown. Messages that also carry another plugin's ```ui or ```app blocks are left to that plugin: their review links open the browser, and `/review <link>` opens the panel.
- Document text, comments and names come from the Review service and are shown as data.
