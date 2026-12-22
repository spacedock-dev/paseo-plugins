# Compass in Paseo

> **Question for reviewers:** Is it clear what the panel can do today?
>
> This briefing tracks the plugin in [compass/](./). Update it as the panel changes.

## At a glance

Open Compass in Explorer beside a Claude Code or Codex session. The panel
follows the focused agent and keeps it when you open a file or terminal.
Each quote shows its entry number and local time when available. Paseo
doesn't yet offer a jump to an entry.

A workspace row in the sidebar shows Off course, Out of date or On track
for the worst stored check among its sessions.

### If Compass does not connect

Run Compass on the computer that runs Paseo's daemon and holds your
sessions. With the Compass skill installed, ask your agent to "open
Compass". The panel never installs or starts Compass.

If the daemon cannot find Compass home or no board answers, choose the
setup that applies to you. The panel has separate instructions for a
missing installation, Docker and a board on another computer. These
choices only change the help you see. A check mark shows your selection. The daemon cannot tell those
setups apart from a missing folder or an unanswered request.

Set `PASEO_COMPASS_HOME` in the daemon's environment to override its
`COMPASS_HOME` or the default `~/.compass`. Open Show technical details
to see the port and address of the newest healthy board. For example,
if the port is 8742, type `http://127.0.0.1:8742` in a browser on the
computer running the session. The address is plain text because you
may be reading Paseo on another device. If the port is unavailable,
the panel omits the address.

## 1. What it is and for whom

Compass is for people who want to check whether an agent's work still matches
their goal while they read the conversation in Paseo.

## 2. What works today

At a glance shows how long the session has run and how many distinct
workspace files its tools reported writing. The panel shows “Unavailable”
for either value the board omits or withholds. A count of zero means
the board found no writes.

Check progress uses AI. Open What is sent to see what Compass shares and
with whom. If Compass can't name the destination, the panel shows how to
set up a CLI provider on the Compass board. Neither the panel nor a paired
app can start a check without a named destination and a nonblank disclosure.

The first check keeps its original notice while it runs, even if you
change whether future checks read CI results or include tool output.

When the panel detects a change, it flags it beside Check progress and
updates What is sent in place. If What is sent is closed, the first press
opens it without starting a check. If Compass detects the change only
when you press, it asks you to wait for the panel to reload. Review What
is sent and press Check progress again.

If the provider or the departures change while you hold Check progress,
release the button and press again to check the updated session.
Compass checks again on release in case the panel hasn’t updated yet.

Only a press starts a check. Cancel names that job. Closing Explorer leaves it running.
Checking a draft saves it as the goal. If another reader saves first, compare
the new goal with your edit and reload before saving again.
Reload goal keeps your words beside the newly saved goal for comparison.
If a check starts while you edit, the panel keeps your draft and disables
typing and Save goal until the check ends.
While a save is pending, the editor disables typing and Cancel. A different
board or session cannot inherit those words or the previous check's Cancel.

"So far" marks a provisional answer, even when the board gives no level.
A running session can show “So far” on the level while the departure
sentence describes a completed check.
Under "Can't tell", the panel shows which way the model leaned, with low
confidence, only if every goal row says it can't tell and leans the same way.

If the reader thought your goal looked done but cited only the agent’s
messages, Compass explains why it still says “Can't tell”. Choose Edit
goal to name a recorded result, such as a created issue, a merged pull
request or a file. If the goal is an excerpt, fill in what done looks like.

“Quiet · Helper working” means the session itself is idle while a linked
helper is active. The next step applies to the parent session.

If Compass cannot run a first check, the panel shows why. You can see a
short wait alongside the instruction to resume AI use or the local time
when the daily limit lifts. If the latest check produced no reading,
the panel shows that summary with any additional detail from Compass.

A cited departure stays visible even when Compass gives no level. The
panel distinguishes “Too early to tell”, “Can't tell” and “Goal too vague
to check”. If a check fails after the goal or work changes, the panel
shows the reason alongside “Out of date”.

If new work alone makes a check out of date, the panel shows the earlier
level and when Compass read it, if available. You can still read departures
from that check and use Steer back, even without a level.

If you sent more messages after saving your goal, read them in the panel.
Choose Edit goal if they change what you want. Otherwise choose Keep goal.
If Compass cannot show every message in full, review them on the board.
While a message is unsettled, the panel asks you to settle it first and
hides Check progress. The daemon checks again before starting a check.
For a changed goal or later work, the panel says the check describes
earlier work or an earlier goal. A withdrawn check has its own notice.

Above On track, the panel shows why Compass chose the level and the
board’s next step when available. A claim can contradict the record
without being a departure. A live estimate uses test and build results
and file paths. It does not read your goal.

When only a passing check is missing, the board can offer a first
Check progress under “Not checked yet”. If a check cannot start, the
panel explains why. After a stopped turn, follow the board’s advice
to ask the agent to continue in the composer, respond to a pending
request or review the result of an ended session. The panel sends nothing.

A level marked “Live monitor” comes from the Compass board. Viewing a
session in Paseo does not keep the monitor running. If the live estimate
raises the monitor’s level, the panel shows the estimate’s reasons when
available. It omits the model’s explanation of the lower level.

If Compass reports that goals are off, restart Compass without
`--no-annotations` to turn them back on. If Compass cannot read the
goal store, the panel shows the board’s recovery instructions when available.

When a check finds departures, the panel gives the board’s count and
names up to two cited entries with their local times when available.
For more entries, it gives the number cited and a time range if every
entry has a time. The reading’s detail follows. If Compass gives only
the reason, the panel reports a departure without a count.
If Compass counts a Codex departure but provides no matching line, the
panel shows the count and says “Departure evidence unavailable”. You
can check again when checks are available. Steer back needs a matching line.

When a check shows a departure, Steer back can suggest a message. Choose
Copy or Put in composer. If the previewed departures change or disappear,
neither action changes your clipboard or composer. The draft goes into that agent's composer on
this device, even if a file covers the conversation. On a wide screen
Paseo focuses the composer. On a phone, close Explorer to edit the draft.
Only you can send it. “Sent” means the agent's next user message appeared
in Paseo. Compass doesn't compare what you sent with the draft.

The panel shows the board's next step. If AI use is paused or you've
reached the daily limit, follow that step even when a saved check says
“Can't tell” or “Too early to tell”. When checks are available, you can
choose Edit goal on the goal card after either result. If the next step
offers Edit goal, the button appears there only. Follow
directions about AI use, prompt size or outcome lines on the Compass board.
Each card that sends you there tells you once where to open the board.
If a paused check asks you to sign in or continue in the Paseo composer,
follow that instruction. You don’t need the board for either step.
Technical details show the port, model, CLI provider, session and workspace IDs,
and daily checks left when available. The provider name cannot identify your
account. If the name changes, review the check settings and press again.
For Claude Code, this section also explains how Compass uses the short
session ID to match the goal. If the draft changed before a check could
start, the Goal row still shows the board's current note when available.

A count of numbered entries cannot tell you which entries went into a
prompt. The panel marks the selection unavailable until Compass publishes it.

Each workspace row can show a Compass badge. Off course covers Slightly,
Off course and Way off course. It comes before Out of date, then On track.
A row with no stored check has no badge.
Can't tell and Codex sessions add nothing. The badge never starts a check.
While Compass cannot answer, every badge is hidden. Turn the badge off
with Compass in the sidebar's Show menu.

### If a check cannot start

When AI use is paused or you reach the daily limit, the panel labels
the last saved check and shows one next step. For an out-of-date check,
the panel explains why and shows when it ran. If the board gives no
time, the panel says “Check time unavailable”.
When AI use is paused, the resume step follows that summary.
At the daily limit, the panel shows the next check time in your local
time, including when you reach the limit as you press Check progress.
If the limit lifts the next day, the time includes “tomorrow”.
If the board gives no reset time, wait for the next update. This also
applies when a saved check asks you to check a later direction again.
If Keep goal fails at the limit, the panel shows what went wrong and
how to review your messages on the board. The wait comes last.

If checks are off for this run, the panel shows the board's restart
instruction once, even on older boards.

A failed or cancelled check shows the board's advice when available.
Only you can start another check. If a check is already running, you
can follow it and press Cancel. If Compass is busy but gives no job to follow, Refresh
reads the board again.

A watch reconnect leaves a pending press alone. If the board repeats
an old failure, the panel keeps the explanation for your latest press.
A newer saved check, a new job or a change of session replaces it.
Technical details close when you switch boards or sessions. If a turn
has stopped, Compass can check while the session works or after it ends.
A record that is still settling needs a few seconds.

## 3. Architecture

The [live panel](client/data.tsx) reads the focused tab's agent ID and keeps
only the workspace and agent IDs in tab state. It watches while Explorer
is visible and Compass is active. A new watch reads immediately on return,
after a disconnect and shortly after a running agent goes idle. The
[view mapping](client/project.ts) uses Compass's session words and joins
citations by fact ID. A later entry adds to the count. A changed goal or a
withdrawn check hides the level. Only the board's earlier level can appear
under "Out of date". Codex never shows a level.

When Compass withholds a level, the panel uses the board's explanation.
A changed record takes priority over an unsettled direction. Either
takes priority over missing evidence for the goal. The panel also shows
independent reasons, such as an incomplete scan, once each. It refers
to the goal alone only when the board lists the rows and neither the
rows nor the steps indicate a saved outcome line. The board supplies
the next step and any advice for individual lines.

The [reason table](client/reasons.ts) covers the board’s
[published vocabulary](shared/levelReasons.ts). To compare it with a
Compass checkout, set `COMPASS_VOCABULARY` to the absolute path of
`frontend/test/fixtures/vocabulary.json` when running `npm run ci`.
The board chooses the action in `next_step.kind`. Older boards can
still send just the sentence and control.

The [workspace row badge](client/Badge.tsx) shares one read for every row
on a host. The [badge order and shared read](client/badges.ts) start when
the first row appears. They read again 30 seconds after the last read ends
and stop when no row is shown. After plugin cleanup, a read that was already
running changes no badge and schedules no further read.

### Panel and bridge

[`index.client.tsx`](index.client.tsx) registers the Explorer panel and the workspace row badge.
The [setup card](client/Setup.tsx) uses the same [refusal messages](client/problems.ts)
for reads and check requests. [Session and badge types](client/types.ts)
describe what the views display.

The [panel](client/Panel.tsx) shows which session it follows, setup problems
and the goal editor. The [progress card](client/Check.tsx) shows the check,
quotes and Steer back. [Activity and details](client/Details.tsx) show the
session facts, technical details and what a check sends. They share
[theme styles and controls](client/ui.tsx).

[`index.server.ts`](index.server.ts) registers the [shared calls](shared/compass.ts).
Startup makes no connection. A paired Paseo app can ask the daemon to read
a session, including the full messages for Keep goal, or request an action.

### Current board connection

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

[Steer back](client/SteerBack.tsx) requests the suggestion with the reader's
clock. Each press registers the displayed words for Claude Code or the
daemon's receipt for Codex. Registration opens the Codex hold on later
user messages until the next successful stored check. The daemon verifies
the board, agent, goal revision and check time. Before preview or registration,
it checks the reading again. If the reading is missing, malformed, withheld,
refused or marked inaccurate, the panel reloads without changing your clipboard
or composer. A changed goal or withdrawn check also makes the panel reload.
New work alone leaves the suggestion available. A second app can request a
Codex preview while the first app uses its receipt for that check.

Each press requires HTTP 200 with `ok: true` and `registered: true`.
For Claude Code, Compass can also confirm that the exact words are still
pending with `registered: false` and `unchanged: true`. A refusal never
carries `unchanged`, so any other `registered: false` is a refusal.
Codex must confirm the receipt with `registered: true` on every press.

You can copy the suggestion again or put it in the composer after copying.
The buttons dim while you wait. If the clipboard takes longer than three
seconds, Paseo reports a copy error and you can try again or use Put in
composer. The original clipboard write may still finish later.
Copy stays available beside the draft note while the suggestion is open.
After a refusal, Refresh reads the board again without repeating the press.

After insertion the panel looks for a later user message every two seconds
while visible. It keeps timeline positions for up to 100 checks in memory
so it can catch up when Explorer reopens. If Paseo can't supply the initial
position, the panel leaves the draft note in place.

## 4. Design per version

The [approved design](design/README.md)
covers 49 states. The [capture harness](design/capture/) opens those states
and examples of a missing installation, missing Codex evidence, a first
pause, a restart, a daily limit without a reset time and a Keep goal
offer or refusal in Paseo
with [synthetic sessions](design/states.ts) in a temporary copy. It captures
desktop, narrow and phone layouts in both themes. A second command captures
the workspace badge. Both commands write only inside their own output folder
and replace images only after every capture succeeds. The package excludes the
examples and the harness.

In the examples, you can edit a goal locally, cancel the edit, open goal
history and expand both disclosures. Save, check, copy and composer actions
are disabled. Paseo handles closing Explorer on phones.

### Owner decisions, 2026-12-14

Keep "Can't tell". Only the board can say that a check above low
cited no departure. Show "The check cited no departure." only when the
board sends `no_departure_cited: true` for a withheld Claude Code level
and reports no failed check. Check progress again beside Edit goal lets
you retry without editing. The panel and daemon both check that the
saved goal has words, the check is eligible and no later direction needs
your answer. A pause still blocks the check.

For a quiet session with no recorded end, show "Start to last recorded
activity" when the board supplies that span, including zero. It ends at
the session's own last activity, even if a child is still working. Without
trustworthy times the tile says "Unavailable".

Offer Keep goal beside Edit goal only for a saved goal and the full set
of messages the board asks you to review. Two messages can have the same
time. If the goal, revision or review changes while you press Keep goal,
release the button and review the new words before pressing again.
The daemon compares every message ID, time and word with a fresh
read on the same connection. It also checks the goal, its revision and
the board's entire request before posting the original request once.
Keep leaves the goal and revision alone. It starts no check. A refusal
or a lost reply sends you back to the board to review the messages.
A pause or a missed update leaves that advice in place. It clears when
the board settles the messages, a new check starts, the goal or session
changes, or you reload.

## 5. Open decisions

For each action the daemon requests reuse with `X-Compass-Client: paseo`
and `Connection: keep-alive` on both health checks, the read and the write.
A board that closes the verified connection can still serve reads. The
daemon refuses the write.

The server requires Compass 3.9.0 or newer, with the version 1 replies.
3.8.0 was the first release with the board routes, but on a long Claude Code
history it answered every new session as ambiguous; 3.8.1 fixed that. 3.9.0
is the first that tells a repeated Copy apart from a refused one.

Show What happened only if the board can supply the events without a model call.

## 6. What's next

The panel subscription and the shared badge read below have both landed.

### Original integration plan

Connect the panel and badges to the shared calls. Subscribe only while the
panel is visible and active. Share one badge read every 30 seconds.

## 7. Changelog

- Explained levels, unverified goals and the next step after a stopped turn.
- Kept the Claude Code short ID note in technical details and removed it from the goal card.
- Connected Running for and Files changed to the board's session data.
- Added Copy and Put in composer for Steer back in Claude Code and Codex.
- Added setup help and kept the saved check visible when Compass declines a new one.
- Added the workspace row badge for the worst stored check across a workspace's sessions.
- Connected the Explorer panel to the focused agent, checks and goal edits.
- Bound writes to the verified board connection and separated Cancel from transcript reads.
- Added the local board connection and server calls.
- Added the panel views and captures for all 49 examples.
- Added the Explorer panel and the idle server entry.
