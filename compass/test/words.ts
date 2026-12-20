// Visible sections from the approved mockup, in reading order. Input values are tested separately.
const follow = "This session · Build the address form Working";
const goal = "Goal Edit goal Goal history · 2 Rebuild the checkout address form with the new country, region and postcode fields. Keep the payment API unchanged. Saved from your first message · 10:31";
const evidence = "Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Steer back Please keep the payment API unchanged. Undo the rename of createPaymentIntent and restore the currency argument in src/api/payments.ts, then carry on with the address fields only. Put in composer Copy You edit and send it. Compass never sends a message to the agent.";
const off = "Is it on track? Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. " + evidence + " Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const glance = "At a glance";
const tiles = "Running for 47 min Files changed 9 +212 −48";
const happened = "What happened";
const events = "Mockup only. Shown if Compass can read these events without a model call. 10:31 You set the goal in your first message 10:36 Read the existing form and the address schema 10:49 Added country, region and postcode fields 10:58 Renamed createPaymentIntent in the payments client 11:12 Test run: 47 passed, 1 failing (payments.spec.ts)";
const technical = "Show technical details";
const privacy = "A progress check sends your goal and session activity to Anthropic. What is sent";
const slightly = "Is it on track? Slightly off course The record contradicts what the agent said. Next step Ask the agent to back up what it said with a check, then check progress again. Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const way = "Is it on track? Way off course The address form is coming along, but the agent also changed the payment API you asked it to keep. " + evidence + " Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const ontrack = "Is it on track? On track The form fields, validation and tests all serve the address form. Nothing outside checkout was changed. Checked 6 min ago Check progress again Uses AI";
const earlyEvents = "Mockup only. Shown if Compass can read these events without a model call. 10:31 You set the goal in your first message 10:36 Read the existing form and the address schema 10:49 Added country, region and postcode fields";
const unchecked = "Is it on track? Not checked yet. Check progress Uses AI";
const locked = "Goal Rebuild the checkout address form with the new country, region and postcode fields. Keep the payment API unchanged. Saved from your first message · 10:31";
const checking = "Is it on track? Reading the session against your goal… Cancel";
const canttell = "Is it on track? Can't tell Leaning: in line with your goal · low confidence The record so far is mostly setup and reading files. There is not enough work yet to compare against the goal. Next step Wait for the agent to finish a turn. Checked 6 min ago";
const noFiles = "Running for 47 min Files changed 0";
const setupEvents = "Mockup only. Shown if Compass can read these events without a model call. 10:31 You set the goal in your first message 10:36 Read the existing form and the address schema";
const quiet = "This session · Polish checkout copy Quiet";
const smallGoal = "Goal Tidy up the copy. Saved from your first message · 11:05";
const vague = "Is it on track? Goal too vague to check Give the goal a specific outcome Compass can check. Next step Edit goal Checked 2 min ago";
const shortTiles = "Running for 9 min Files changed 3 +31 −27";
const shortEvents = "Mockup only. Shown if Compass can read these events without a model call. 11:05 You set the goal in your first message 11:08 Edited button labels on the payment step 11:12 Changed 27 strings in locales/en.json";
const newGoal = "Goal Edit goal Goal history · 3 Add country, region and postcode fields. Leave all payment files alone. Edited by you · just now";
const stale = "Is it on track? Last saved check Out of date This check describes earlier work or an earlier goal. Checked 6 min ago Check progress again Uses AI";
const workStale = "Is it on track? Last saved check Out of date Earlier level: Off course · read 11:00 This check describes earlier work or an earlier goal. From the earlier check " + evidence + " Check progress again Uses AI";
const withdrawn = "Is it on track? Last saved check Out of date This check was withdrawn. Checked 6 min ago Check progress again Uses AI";
const codex = "Is it on track? Departs from your goal · 1 The address form is coming along, but the agent also changed the payment API you asked it to keep. \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Steer back Please keep the payment API unchanged. Undo the rename of createPaymentIntent and restore the currency argument in src/api/payments.ts, then carry on with the address fields only. Put in composer Copy You edit and send it. Compass never sends a message to the agent. Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const openAI = "A progress check sends your goal and session activity to OpenAI. What is sent";
const codexClear = "Is it on track? No departure found in what Compass read The form fields, validation and tests all serve the address form. Nothing outside checkout was changed. Checked 6 min ago Check progress again Uses AI";
const unsupported = "Compass can't check this kind of session yet. Next step Open a Claude Code or Codex session.";
const firstPress = "Is it on track? Reading the session against your goal… Cancel This session's own harness reads it. Sent: your goal, a bounded set of entries, and your messages and the agent's messages, whole or partial, within the prompt budget, and your expected outcome lines. The agent's newest final reply, as its transcript records one, goes whole, up to 16,384 characters. Tool output is included by default: a check's command, result and last 180 characters of output as printed, the paths of the files it wrote, the repository and number of a pull request it created, and the names of skills it used; agent messages may quote it. Other commands go too, with their output. To: Anthropic, off this machine, with credential shapes redacted, through your Claude Code CLI and its sign-in using claude-sonnet-5-5, spending your capacity. That CLI also sends its working directory, platform, shell, OS version, date and device identifier, and under a Claude account sign-in your email address and account ID. GitHub or GitLab: a request your goal or session names has checks read with your gh or glab login, sending repository and number or branch. --no-ci-read or the switch stops it. A reading is a model's account of the evidence, never a verification that the work was done.";
const expanded = "A progress check sends your goal and session activity to Anthropic. What is sent This session's own harness reads it. Sent: your goal, a bounded set of entries, and your messages and the agent's messages, whole or partial, within the prompt budget, and your expected outcome lines. The agent's newest final reply, as its transcript records one, goes whole, up to 16,384 characters. Tool output is included by default: a check's command, result and last 180 characters of output as printed, the paths of the files it wrote, the repository and number of a pull request it created, and the names of skills it used; agent messages may quote it. Other commands go too, with their output. To: Anthropic, off this machine, with credential shapes redacted, through your Claude Code CLI and its sign-in using claude-sonnet-5-5, spending your capacity. That CLI also sends its working directory, platform, shell, OS version, date and device identifier, and under a Claude account sign-in your email address and account ID. GitHub or GitLab: a request your goal or session names has checks read with your gh or glab login, sending repository and number or branch. --no-ci-read or the switch stops it. A reading is a model's account of the evidence, never a verification that the work was done.";
const live = ontrack.replace("On track", "Live monitor On track").replace("Checked 6 min ago Check progress again", "Check progress");
const history = "Goal Edit goal Goal history · 2 Rebuild the checkout address form with the new country, region and postcode fields. Keep the payment API unchanged. Saved from your first message · 10:31 Add country and postcode fields to checkout. Edited by you · 10:28 Rebuild the address form. Saved from your first message · 10:24";
const edit = "Goal Cancel Save goal";
const composer = "Is it on track? Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 In the composer below. Edit it if you like, then send. Nothing is sent until you do. Copy Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const sent = "Is it on track? Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Sent. Give the agent a turn, then check progress again. Checked 6 min ago · 14 new entries since Check progress again Uses AI";
const homeMissing = "Paseo can't find Compass home. Next step Set PASEO_COMPASS_HOME to the Compass folder on the computer running Paseo's daemon. Compass home defaults to COMPASS_HOME or ~/.compass on the daemon machine.";
const noBoard = "No Compass board answered. Next step Start Compass on the computer running Paseo's daemon.";
const setup = "Compass checks your agent's work against your goal. Compass and your sessions must be on the computer running Paseo's daemon. Which setup applies? Compass isn't installed Paseo runs in Docker Compass runs elsewhere";
const docker = "The Compass plugin can't reach the board from Docker. Next step Run Paseo's daemon outside Docker on the computer running Compass.";
const secondHost = "Paseo and Compass are on different computers. Next step Run Compass on the computer running Paseo's daemon.";
const boards = "Show technical details Board Port 8742 · newest healthy board Board address http://127.0.0.1:8742 Check model claude-sonnet-5-5 Entries read #1, #4, #12, #22, #41, #43 Prompt size 38 KB of 512 KB Agent claude · a1-7f3c2e Workspace storefront/checkout-redesign Daily checks 94 of 100 left";
const boardOld = "This version of Compass is too old for the plugin. Next step Update Compass on the computer running Paseo.";
const pluginOld = "This board needs a newer plugin. Next step Update the Compass plugin in Paseo.";
const starting = "The agent is starting. Next step Compass will look for the session when the agent is ready.";
const missing = "Compass has not found this session. Next step Check that this session appears on the Compass board. Open the Compass board on the computer running this session.";
const paused = "Is it on track? AI use is paused. Next step Resume AI use on the Compass board. Last saved check Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Checked 6 min ago · 14 new entries since Open the Compass board on the computer running this session.";
const cap = "Is it on track? You reached the daily limit for checks. Next step You can check progress again at 14:35. Last saved check Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Checked 6 min ago · 14 new entries since";
const failed = "Is it on track? The check timed out. Check progress again Uses AI";
const cancelled = "Is it on track? Check cancelled. Check progress again Uses AI";
const conflict = "Someone saved a different goal. Add postcode validation for Canada and Japan. Keep the payment API unchanged. Your edit is still here. Your edit Reload goal";
const changed = "Is it on track? The goal changed before the check started. Reload goal";
const running = "Is it on track? A check is already running. Reading the session… Cancel";
const busy = "Is it on track? Compass is busy with another check. Refresh";
const race = "Is it on track? The check already stopped. Refresh";
const noGoal = "No goal yet Edit goal";
const noGoalEvents = "Mockup only. Shown if Compass can read these events without a model call. 10:36 Read the existing form and the address schema 10:49 Added country, region and postcode fields 10:58 Renamed createPaymentIntent in the payments client 11:12 Test run: 47 passed, 1 failing (payments.spec.ts)";
const draft = "Goal Edit goal Rebuild the checkout address form with the new country, region and postcode fields. Keep the payment API unchanged. Drafted from your first message · 10:31";
const adopt = "Is it on track? Not checked yet. Checking saves this draft as your goal. Check progress Uses AI";
const messageEvents = "Mockup only. Shown if Compass can read these events without a model call. 10:31 You sent your first message 10:36 Read the existing form and the address schema 10:49 Added country, region and postcode fields 10:58 Renamed createPaymentIntent in the payments client 11:12 Test run: 47 passed, 1 failing (payments.spec.ts)";
const refused = "The draft changed. Compass didn't start a check. Reload goal";
const unreadable = "Saved goal unavailable Next step Check that Compass can read its saved goals.";
const copyRefused = "Is it on track? Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Compass could not record the copy. Your clipboard and composer are unchanged. Refresh Checked 6 min ago · 14 new entries since";
const store = "Is it on track? Compass can't show the number of daily checks left. Next step Check that Compass can read its saved settings. Last saved check Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Checked 6 min ago · 14 new entries since";
const disabled = "Is it on track? Checks are turned off for this run. Next step Restart Compass with checks enabled. Last saved check Off course The address form is coming along, but the agent also changed the payment API you asked it to keep. Departs from your goal · 1 \"Keep the payment API unchanged\" Agent said I'll also tidy the payments client: rename createPaymentIntent to startPayment and drop the legacy currency argument. #41 · 10:58 File write src/api/payments.ts +18 −9 #43 · 10:59 Checked 6 min ago · 14 new entries since";
const unknown = "Is it on track? On track The form fields, validation and tests all serve the address form. Nothing outside checkout was changed. Check time unavailable Check progress again Uses AI";
const withheld = "Is it on track? The latest progress check did not produce a reading. Check progress again Uses AI";

const keepAtLimit = "Is it on track? Daily check limit reached. Last saved check Can't tell A later direction of yours is unsettled. Checked 6 min ago The list changed. You sent a later message. If it changes your goal, edit the goal to include it. If it doesn't, keep the goal on the Compass board. Open the Compass board on the computer running this session. Next step ";

export const words = {
  "off": [follow, goal, off, glance, tiles, happened, events, technical, privacy],
  "slightly": [follow, goal, slightly, glance, tiles, happened, events, technical, privacy],
  "way": [follow, goal, way, glance, tiles, happened, events, technical, privacy],
  "ontrack": [follow, goal, ontrack.replace("On track", "So far: On track"), glance, tiles, happened, earlyEvents, technical, privacy],
  "unchecked": [follow, goal, unchecked, glance, tiles, happened, events, technical, privacy],
  "checking": [follow, locked, checking, glance, tiles, happened, events, technical, privacy],
  "canttell": [follow, goal, canttell, glance, noFiles, happened, setupEvents, technical, privacy],
  "vague": [quiet, smallGoal, vague, glance, shortTiles, happened, shortEvents, technical, privacy],
  "stale": [follow, newGoal, stale, glance, tiles, happened, events, technical, privacy],
  "work-stale": [follow, goal, workStale, glance, tiles, happened, events, technical, privacy],
  "withdrawn": [follow, goal, withdrawn, glance, tiles, happened, events, technical, privacy],
  "codex": [follow, goal, codex, glance, tiles, happened, events, technical, openAI],
  "codex-clear": [follow, goal, codexClear, glance, tiles, happened, earlyEvents, technical, openAI],
  "codex-no-line": [follow, goal, "Is it on track? Departure evidence unavailable Compass found 1 departure. Checked 6 min ago Check progress again Uses AI", glance, tiles, happened, events, technical, openAI],
  "keep-goal": [follow, locked, "Is it on track? Can't tell A later direction of yours is unsettled. Next step Settle your message first. You sent a later message. If it changes your goal, edit the goal to include it. If it doesn't, keep the goal on the Compass board. Then check progress again. You said Add postcode validation. Edit goal Keep goal Open the Compass board on the computer running this session. Checked 6 min ago", glance, tiles, happened, events, technical, privacy],
  "unsupported": [follow, unsupported],
  "first-press": [follow, locked, firstPress, glance, tiles, happened, events, technical, privacy],
  "privacy": [follow, goal, off, glance, tiles, happened, events, technical, expanded],
  "live": [follow, goal, live, glance, tiles, happened, earlyEvents, technical, privacy],
  "history": [follow, history, off, glance, tiles, happened, events, technical, privacy],
  "edit": [follow, edit],
  "composer": [follow, goal, composer, glance, tiles, happened, events, technical, privacy],
  "sent": [follow, goal, sent, glance, tiles, happened, events, technical, privacy],
  "home-missing": [follow, homeMissing, setup],
  "no-board": [follow, noBoard, 'With the Compass skill installed, ask your agent to "open Compass".', setup],
  "not-installed": [follow, "Compass isn't installed. Next step Follow the setup guide at github.com/spacedock-dev/compass to start the board.", setup],
  "docker": [follow, docker, setup],
  "second-host": [follow, secondHost, setup],
  "multiple-boards": [follow, goal, ontrack, glance, tiles, happened, earlyEvents, boards, privacy],
  "board-old": [follow, boardOld],
  "plugin-old": [follow, pluginOld],
  "starting": [follow, starting],
  "missing": [follow, missing],
  "paused": [follow, locked, paused, glance, tiles, happened, events, technical, privacy],
  "keep-at-limit": [follow, locked, keepAtLimit + "You can check progress again at 14:35.", glance, tiles, happened, events, technical, privacy],
  "keep-at-limit-no-reset": [follow, locked, keepAtLimit + "Wait for the next update.", glance, tiles, happened, events, technical, privacy],
  "restart-checks": [follow, locked, "Is it on track? Checks are turned off for this run. Next step Model calls are off for this run. Restart without --no-observer-model or its alias --no-harness-usage to allow a reading.", glance, tiles, happened, events, technical, privacy],
  "first-pause": [follow, locked, "Is it on track? AI use is paused. Next step Resume AI use on the Compass board. Open the Compass board on the computer running this session.", glance, tiles, happened, events, technical, privacy],
  "daily-cap": [follow, locked, cap, glance, tiles, happened, events, technical, privacy],
  "daily-cap-no-reset": [follow, locked, "Is it on track? Daily check limit reached. Next step Wait for the next update.", glance, tiles, happened, events, technical, privacy],
  "failed": [follow, locked, failed, glance, tiles, happened, events, technical, privacy],
  "cancelled": [follow, locked, cancelled, glance, tiles, happened, events, technical, privacy],
  "conflict": [follow, conflict],
  "revision-changed": [follow, locked, changed, glance, tiles, happened, events, technical, privacy],
  "running": [follow, locked, running, glance, tiles, happened, events, technical, privacy],
  "busy": [follow, locked, busy, glance, tiles, happened, events, technical, privacy],
  "cancel-race": [follow, locked, race, glance, tiles, happened, events, technical, privacy],
  "no-goal": [follow, noGoal, glance, tiles, happened, noGoalEvents, technical, privacy],
  "draft": [follow, draft, adopt, glance, tiles, happened, messageEvents, technical, privacy],
  "draft-refused": [follow, refused, glance, tiles, happened, messageEvents, technical, privacy],
  "goal-unavailable": [follow, unreadable],
  "binding": [follow, goal, off, glance, tiles, happened, events, technical, privacy],
  "copy-refused": [follow, locked, copyRefused, glance, tiles, happened, events, technical, privacy],
  "store-unavailable": [follow, locked, store, glance, tiles, happened, events, technical, privacy],
  "run-disabled": [follow, locked, disabled, glance, tiles, happened, events, technical, privacy],
  "unknown": [follow, goal, unknown, glance, tiles, happened, earlyEvents, technical, privacy],
  "withheld": [follow, locked, withheld, glance, tiles, happened, events, technical, privacy],
};
