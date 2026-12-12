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
keep the proposed board fields together while the replies are being settled.

The [panel](client/Panel.tsx) shows which session it follows, setup problems
and the goal editor. The [progress card](client/Check.tsx) shows the check,
quotes and Steer back. [Activity and details](client/Details.tsx) show the
session facts, technical details and what a check sends. They share
[theme styles and controls](client/ui.tsx).

[`index.server.ts`](index.server.ts) starts without opening a connection.
The [request helper](server/request.ts) accepts HTTP only on 127.0.0.1 and
refuses redirects. Nothing calls it yet.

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

Show What happened only if the board can supply the events without a model call.

## 6. What's next

Connect the panel to the board through the plugin server.

## 7. Changelog

- Added the panel views and captures for all 49 examples.
- Added the Explorer panel and the idle server entry.
