# Compass

Open Compass in Paseo's Explorer beside a Claude Code or Codex session.
The panel follows the focused agent and keeps it when you switch to a file
or terminal. Read the goal, edit it or press Check progress. The panel
shows the board's answer with entry numbers and times for quotes.

Check progress uses AI. Expand What is sent for the model's destination
and the session data it receives. Checking a draft saves it as your goal.
Cancel stops a running check. Closing the panel only stops watching it.

The plugin server lets paired Paseo apps read Compass session details and
stored progress checks on the daemon machine. With a compatible board,
they can start or cancel a progress check, save a goal and register a Steer back
correction for copying or insertion. A progress check can use your AI allowance.
The server never sends a message to your agent.

A badge on each workspace row in the sidebar shows the worst stored progress
check among the workspace's sessions: Off course, Out of date or On track.
The app reads stored checks every 30 seconds while a row is shown. The
badge never starts a check.

The server finds Compass by file names and ages in the daemon's Compass home.
It never opens the state files. It contacts only 127.0.0.1. Run Compass on
the same machine as the Paseo daemon.
