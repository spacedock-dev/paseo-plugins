# Compass

Compass shows whether a Claude Code or Codex session still matches your goal, in a
panel in Paseo's Explorer. Read the session's goal, edit it and press Check progress
to see where the agent departs from your goal, with quotes from the session. A badge
on a workspace row in the sidebar shows the worst eligible stored check among that
workspace's sessions.

## How it works

Compass is a separate dashboard that runs on your computer. It reads your agents'
session files and keeps your goals and progress checks. This plugin connects Paseo
to it. The panel follows the focused agent tab and keeps that agent while a file or
terminal tab has focus. Quotes show the entry number and time when Compass has them.

Check progress uses AI, and only your press starts a check. Cancel stops a running
check. Closing the panel only stops watching it. Checking a draft goal saves it as
your goal. Edit goal opens the goal editor. When a stored check finds a departure,
Steer back suggests a correction. Put in composer adds it to the agent's composer on
your device, and Copy copies it. You edit and send it yourself. The plugin never
sends a message to your agent.

When you send a later message, Compass can show all the messages that might
change your saved goal. Read them and choose Edit goal or Keep goal. If the
panel cannot show them in full, review them on the board. Keeping the goal
starts no check.

A badge reads Off course, Out of date or On track, in that order of priority. Off
course and On track come only from a stored Claude Code check with a level. A stored
check is Out of date when the goal changed after it or Compass marks it stale.
Codex, Can't tell and withheld checks add nothing unless they are out of date, and a
row with nothing to show has no badge. The badge never starts a check.

Choose Show technical details to see the board's port, the check model, the CLI
provider and the daily checks left when Compass reports them. What is sent
expands Compass's own description of what a check sends and where.

## Setup

- Compass 3.9.0 or newer, installed and running on the computer that runs the Paseo
  daemon, with your sessions on that computer too. The plugin never installs or
  starts Compass. Compass publishes builds for macOS and Linux.
- Paseo 0.20.2 or newer. Compass measured the panel with Paseo 0.20.2 and 0.21.1
  on macOS, in the desktop and web apps and on an iPhone.
- Claude Code or Codex sessions. For other agents the panel says Compass can't check
  that kind of session yet.
- The daemon finds Compass home in `PASEO_COMPASS_HOME`, then `COMPASS_HOME`, then
  `~/.compass`. Set these in the daemon's environment, because a daemon started by the
  desktop app or at login may not see your shell's settings.
- Paseo in Docker and a Compass board on another computer are not supported.

## Trust and network

Paseo plugins are trusted code with no sandbox. This plugin's server runs with the
Paseo daemon and has your account's access to files, processes and the network.

The plugin itself contacts only the Compass board on 127.0.0.1, at the port Compass
publishes, and refuses redirects. It sends the agent's session ID, your goal edits,
Keep goal requests, check and cancel requests, Steer back requests with your time
zone and copy records. Its reads never ask Compass for model work.

A Check progress press makes the board send your goal and recent session activity,
including some tool output, to the model destination shown under What is sent. That
activity is your messages, on Claude Code the agent's messages, and commands with
their results, some output and the paths of files the agent wrote. By default the
destination is Anthropic through your Claude Code CLI and its sign-in, or OpenAI
through your Codex CLI and its sign-in. Your Claude Code settings can send it to
Amazon Bedrock, Google Vertex AI or a host you configured instead. When Compass
cannot name where your settings send it, What is sent says so, and a check still
sends your goal and messages but no tool output, though on Claude Code the agent's
messages may quote it. The Claude Code CLI also sends its working directory and
device details and, under a Claude account sign-in, your email address and account
ID. A check spends your capacity and counts toward Compass's daily limit. Compass
gives that model no tools through Claude Code and a read-only sandbox through Codex.

When your goal names a pull request or merge request by URL, or a Claude Code session
records a pull request or a pushed branch, the check may read its CI checks with your
gh or glab login. That sends GitHub or GitLab the repository and the number, or for
GitHub the pushed branch. A GitLab merge request is read only when your goal names it
by URL. The names and results of those checks go on to the model with the rest of the
activity. Compass's settings can turn that off.

## What it reads and writes

The daemon looks only at the names and ages of Compass's state files in Compass
home. It never opens them. Through Compass it reads what Compass collects from your
Claude Code sessions, under `~/.claude/projects` by default, and your Codex sessions,
under `~/.codex/sessions` by default. From Paseo it reads each agent's workspace,
provider and session ID, and the focused agent's title and status.

Compass records the goals you save or keep, check and cancel requests, and a
copy record each time you use Put in composer or Copy. Put in composer adds the
correction to that agent's draft on your device. Copy puts it on your clipboard. Nothing
reaches the agent until you send it. The plugin stores nothing of its own beyond
workspace and agent IDs in Paseo's tab state and, for Codex, copy receipts in the
daemon's memory.

## Paired apps

When you enable the plugin, every Paseo app paired with this daemon, including phones,
can read goals, quotes and correction text over Paseo's connection. Paired apps can
also read the full messages shown for Keep goal. Each can save or keep goals,
start progress checks that send session content to the model provider and
spend your daily allowance, cancel checks and register Steer back corrections.
Compass cannot tell which app pressed. Pair only apps you trust with those words and
actions.

## Limits

- Codex sessions show departures and quotes with no level.
- On track means Compass found no departure in what it read. It does not prove the
  work is done.
- The open panel reads Compass every 10 seconds while it is visible, every 2 seconds
  during a check and about 2 seconds after the agent's turn ends. Badges read stored
  checks every 30 seconds while a workspace row is shown.
- Saving or keeping a goal, a check press, Cancel, Steer back and copy records
  need the board to keep the verified connection open. If the connection closes,
  the plugin refuses the request.
- When AI use is paused or you reach the daily limit, the panel keeps the last saved
  check and shows one next step.
- Paseo cannot jump to a quoted entry yet.
