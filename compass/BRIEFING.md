# Compass in Paseo

> **Question for reviewers:** Is it clear what the panel can do today?
>
> This briefing tracks the plugin in [compass/](./). Update it as the panel changes.

## At a glance

Open Compass in Explorer to see "Compass is not connected yet."

## 1. What it is and for whom

Compass is for people who want to check whether an agent's work still matches
their goal while they read the conversation in Paseo.

## 2. What works today

The panel uses Paseo's theme. It shows the same message in every workspace.
It does not read the conversation, check a goal or contact a service.

## 3. Architecture

[`index.client.tsx`](index.client.tsx) registers the Explorer panel.
The [client entry for panel data](client/data.tsx) returns the disconnected
message until a session is available. [Session and badge types](client/types.ts)
describe what the views display.

The [panel](client/Panel.tsx) shows which session it follows, setup problems
and the goal editor. The [progress card](client/Check.tsx) shows the check,
quotes and Steer back. [Activity and details](client/Details.tsx) show the
session facts, technical details and what a check sends. They share
[theme styles and controls](client/ui.tsx).

[`index.server.ts`](index.server.ts) registers the [shared calls](shared/compass.ts).
Startup makes no connection. A paired Paseo app can ask the daemon to read
a session or request an action. The shipped panel does neither yet.

[Discovery](server/board.ts) looks in the daemon's `PASEO_COMPASS_HOME`,
then `COMPASS_HOME`, then `~/.compass`, using the first configured location.
It checks file names and modification times without opening state files.
The newest healthy board wins, with the lower port first on a tie. The
[request helper](server/request.ts) talks directly to 127.0.0.1 and refuses
redirects. Run Compass on the daemon machine. Docker and second hosts
are unsupported.

[Session lookup](server/session.ts) checks the agent's workspace and reads
its full provider ID from Paseo. The board resolves that ID to its own key.
A separate batch read retrieves stored check states for workspace badges.
The server checks contract version 1 on both reads.

The watch reads immediately, then every ten seconds or every two during a job.
It also reads about two seconds after a turn ends. Closing the watch leaves
the job running. Only the reader's [check action](server/actions.ts) starts
a job. Cancel verifies the session against the stored checks and names
the job, even when the transcript is changing. Goal edits carry the
displayed revision.
Steer back uses the reader's clock. Codex copy receipts stay on the daemon.
The server never sends a message to an agent.

## 4. Design per version

The [approved design](https://github.com/spacedock-dev/compass/tree/main/docs/plans/paseo-plugin)
covers 49 states. The [capture harness](design/capture/) opens them in Paseo
with [synthetic sessions](design/states.ts) in a temporary copy. It captures
desktop, narrow and phone layouts in both themes. The package excludes the
examples and the harness.

In the examples, you can edit a goal locally, cancel the edit, open goal
history and expand both disclosures. Save, check, copy and composer actions
are disabled. Paseo handles closing Explorer on phones.

## 5. Open decisions

The board must keep the verified HTTP connection open through the action.
The current HTTP/1.0 board closes it after each reply. Reads still work.
The server refuses writes until Compass supports connection reuse.

Copy and Put in composer require explicit confirmation from Compass for
both providers. Today's Claude route returns only `ok`, even on a refusal.
The plugin refuses Claude copies and inserts until Compass returns both
`ok: true` and `registered: true`.

The last release before the board routes was 3.7.1. The server requires
a newer stable release with the version 1 replies. Pin the minimum when
Compass publishes its first release with these routes.

Show What happened only if the board can supply the events without a model call.

## 6. What's next

Connect the panel and badges to the shared calls. Subscribe only while the
panel is visible and active. Share one badge read every 30 seconds.

## 7. Changelog

- Bound writes to the verified board connection and separated Cancel from transcript reads.
- Added the local board connection and server calls.
- Added the panel views and captures for all 49 examples.
- Added the Explorer panel and the idle server entry.
