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
[`index.server.ts`](index.server.ts) starts without opening a connection.
The [request helper](server/request.ts) accepts HTTP only on 127.0.0.1 and
refuses redirects. Nothing calls it yet.

## 4. Design per version

The [draft mockup](design/mockup.html) and [reference images](design/images/)
show the proposed screens. Only the disconnected message ships today.
The [capture harness](design/capture/) shows that message in Paseo on desktop,
in a 320 px Explorer and on a phone, in both themes.

## 5. Open decisions

The panel design awaits sign-off.

## 6. What's next

Replace the draft with the approved design and connect the panel to Compass.

## 7. Changelog

- Added the Explorer panel and the idle server entry.
