// Synthetic demo data for design captures. Nothing here comes from a real review.
// The capture intercepts the Paseo WebSocket: the plugin's RPC calls are answered from here and never
// reach the daemon, and any Review card in the chat is rewritten to the demo review.
const now = Date.now();
const iso = (hoursAgo) => new Date(now - hoursAgo * 3600_000).toISOString();

export const DEMO_URL = "https://review.example.com/r/demo-offline-sync";
const QUESTION = "Is offline sync for Field Notes ready to build?";

const DOCUMENT = `# Offline sync for Field Notes

Field Notes loses edits when a phone drops its connection mid-save. This plan keeps every edit on the device and syncs it when the network returns.

## Goals

- No edit is ever lost, even after the app is closed offline.
- Sync finishes within five seconds of the network coming back.
- Two people editing the same note see both changes.

## How a save flows

\`\`\`mermaid
flowchart LR
  E[Edit] --> Q[Local queue]
  Q -->|online| S[Sync service]
  Q -->|offline| W[Wait for network]
  W --> S
  S --> M{Conflict?}
  M -->|no| D[Done]
  M -->|yes| R[Merge both edits]
\`\`\`

## Storage

| Item | Where | Kept for |
|---|---|---|
| Pending edits | SQLite on the device | Until synced |
| Sync cursor | SQLite on the device | Always |
| Merged notes | Sync service | Always |

## Merge rule

Edits merge per paragraph. When both sides change the same paragraph, the later edit wins and the earlier one is kept as a revision.

\`\`\`ts
export function merge(local: Note, remote: Note): Note {
  return { ...remote, paragraphs: mergeParagraphs(local.paragraphs, remote.paragraphs) };
}
\`\`\`

## Rollout

1. Ship the local queue behind a flag.
2. Turn on sync for internal testers.
3. Open it to everyone after two quiet weeks.

## Open questions

- Should a merged revision be visible in the note's history?
- How long should an offline queue be kept before we warn the user?
`;

export const demoSnapshot = () => ({
  shareUrl: DEMO_URL,
  briefingId: "briefing:demo",
  version: 2,
  question: QUESTION,
  publishedAt: iso(26),
  artifactSha256: "0b98f82c4e1d9a7356f0e2b8c1d4a9e7f3b6c0d2e5a8f1b4c7d0e3a6b9c2f5e8",
  documentName: "offline-sync.md",
  mediaType: "text/markdown",
  document: DOCUMENT,
  reviewerName: "Ada",
  publisherAccess: true,
  commentSource: "publisher",
  comments: [
    {
      id: "c1", author: "Grace", authorKind: "person", mine: false, earlierVersion: false, receivedAt: iso(20),
      quote: "Sync finishes within five seconds of the network coming back.",
      body: "Five seconds on a weak signal? Maybe measure this on 3G first.",
    },
    {
      id: "c2", author: "Ada", authorKind: "person", mine: true, earlierVersion: false, receivedAt: iso(6),
      quote: "the later edit wins and the earlier one is kept as a revision",
      body: "Can the earlier edit be shown inline instead of only in history?",
    },
    {
      id: "c3", author: "Linus", authorKind: "person", mine: false, earlierVersion: true, receivedAt: iso(30),
      quote: null, body: "The storage table should say what happens on sign-out.",
    },
  ],
  decision: null,
  fetchedAt: new Date(now).toISOString(),
});

const row = (id, title, documentName, source, hoursAgo, state = "active") => ({
  shareUrl: id === "demo-offline-sync" ? DEMO_URL : `https://review.example.com/r/${id}`,
  title,
  documentName,
  localPath: source === "published" ? `~/projects/field-notes/docs/${documentName}` : null,
  source,
  createdAt: iso(hoursAgo),
  expiresAt: new Date(now + (7 * 24 - hoursAgo) * 3600_000).toISOString(),
  revokedAt: null,
  openedAt: source === "opened" ? iso(hoursAgo - 1) : null,
  state,
});

export const demoHome = () => ({
  rows: [
    row("demo-offline-sync", QUESTION, "offline-sync.md", "published", 26),
    row("demo-search", "Which search index should notes use?", "search-index.md", "published", 50),
    row("demo-onboarding", "Does the new onboarding read well?", "onboarding-copy.md", "published", 120),
    row("demo-export", "Export to PDF: approve the layout?", "pdf-export.md", "published", 200, "expired"),
    row("demo-billing", "Billing page redesign", "billing.md", "opened", 8),
    row("demo-a11y", "Accessibility audit, March", "a11y-audit.md", "opened", 70),
  ],
  paired: ["https://review.example.com"],
  listError: null,
  fetchedAt: new Date(now).toISOString(),
});

export const demoCard = {
  shareUrl: DEMO_URL,
  title: QUESTION,
  question: QUESTION,
  documentName: "offline-sync.md",
  version: 2,
  commentCount: 3,
  decision: null,
};

const PLUGIN = "spacedock-review";
const answers = {
  "review.home": demoHome,
  "review.open": demoSnapshot,
  "review.comment": () => ({ resultId: "result:demo", as: "Ada" }),
};

/** Rewrites any object that looks like a Review card (has a shareUrl) to the demo card. */
function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    if (typeof value.shareUrl === "string" && "commentCount" in value) return { ...value, ...demoCard };
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  }
  return value;
}

/** Installs the demo on a Playwright browser context. */
export async function installDemo(ctx) {
  await ctx.routeWebSocket(/localhost:6767\/ws/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (typeof m === "string" && m.includes('"plugin.rpc.invoke.request"')) {
        const frame = JSON.parse(m);
        const req = frame.message;
        if (req?.pluginId === PLUGIN && answers[req.method]) {
          ws.send(JSON.stringify({
            type: "session",
            message: { type: "plugin.rpc.invoke.response", payload: { requestId: req.requestId, output: answers[req.method]() } },
          }));
          return;
        }
      }
      server.send(m);
    });
    server.onMessage((m) => {
      if (typeof m === "string" && m.includes("commentCount")) {
        try { ws.send(JSON.stringify(scrub(JSON.parse(m)))); return; } catch { /* fall through */ }
      }
      ws.send(m);
    });
  });
}
