# Compass

Open Compass in Paseo's Explorer. The panel says "Compass is not connected yet."
It makes no network requests and reads no conversation data.

The plugin server lets paired Paseo apps read Compass session details and
stored check states on the daemon machine. They can request or cancel a check,
save a goal and register a correction for copying or insertion. A check can
use your model allowance. The server never sends a message to your agent.

The server finds Compass by file names and ages in the daemon's Compass home.
It never opens the state files. It contacts only 127.0.0.1. Run Compass on
the same machine as the Paseo daemon.
