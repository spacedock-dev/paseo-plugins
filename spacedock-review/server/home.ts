// Review Home for this computer: the reviews its device published, plus the ones opened here.
// Relay's GET /api/briefings lists the device's shares but carries no titles, so titles come from
// the plugin's own publish records, rr's local publish records when rr is installed, and reviews this
// plugin has opened. The device credential is
// read per request, sent only to its own origin, and never logged.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HomeList, HomeRow, ReviewSnapshot } from "../shared/review";
import { hasShareShape, isShareUrl } from "../shared/review";
import { CredentialError, loadCredential } from "./credential";
import { readPublishRecords } from "./publish";
import { isText, readBinding } from "./review-api";
import { PATHS, type ReplyBody, replyJson, reviewUrl } from "../shared/review-paths";
import { deviceCredential, pairedOrigins, REDIRECT_REFUSED, request, rrCredentialDir, stateDir } from "./relay";

const openedFile = () => join(stateDir(), "opened.json");
const OPENED_LIMIT = 50;

interface Opened {
  shareUrl: string;
  title: string | null;
  documentName: string | null;
  openedAt: string;
}

async function readOpened(): Promise<Opened[]> {
  try {
    const raw = JSON.parse(await readFile(openedFile(), "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as Opened[]).filter((o) => hasShareShape(o?.shareUrl ?? "")) : [];
  } catch {
    return [];
  }
}

/** Remember a review opened in Paseo, so Home can list it with its title. */
export async function recordOpened(snapshot: ReviewSnapshot): Promise<void> {
  const list = (await readOpened()).filter((o) => o.shareUrl !== snapshot.shareUrl);
  list.unshift({
    shareUrl: snapshot.shareUrl,
    title: snapshot.question,
    documentName: snapshot.documentName,
    openedAt: new Date().toISOString(),
  });
  const file = openedFile();
  await mkdir(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(list.slice(0, OPENED_LIMIT)), { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600);
}

interface LocalPublish {
  title: string | null;
  documentName: string | null;
  localPath: string | null;
  expiresAt: string | null;
}

/**
 * What rr on this computer remembers about its publishes, by share link. rr keeps one record per
 * published source under continuity/sources; the plugin reads only the share link, the source path,
 * the expiry and the Briefing's question and file name from it.
 */
async function localPublishes(): Promise<Map<string, LocalPublish>> {
  const dir = join(rrCredentialDir(), "continuity", "sources");
  const out = new Map<string, LocalPublish>();
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json"));
  } catch {
    // No rr on this computer, or it never published: only the plugin's own records follow.
  }
  await Promise.all(
    names.map(async (name) => {
      try {
        const rec = JSON.parse(await readFile(join(dir, name), "utf8")) as {
          shareUrl?: string;
          path?: string;
          accepted?: { shareUrl?: string; expiresAt?: string; manifest?: { files?: Array<{ uri?: string }> } };
          snapshot?: string;
        };
        const shareUrl = rec.accepted?.shareUrl ?? rec.shareUrl;
        if (!shareUrl || !hasShareShape(shareUrl)) return;
        let title: string | null = null;
        let documentName = rec.accepted?.manifest?.files?.[0]?.uri ?? null;
        if (rec.snapshot) {
          try {
            const snap = JSON.parse(Buffer.from(rec.snapshot, "base64").toString("utf8")) as {
              briefing?: { question?: string; artifacts?: Array<{ uri?: string }> };
            };
            title = snap.briefing?.question?.trim() || null;
            documentName ??= snap.briefing?.artifacts?.[0]?.uri ?? null;
          } catch {
            // A snapshot in another format; keep what the record itself says.
          }
        }
        const prior = out.get(shareUrl);
        out.set(shareUrl, {
          title: title ?? prior?.title ?? null,
          documentName: documentName ?? prior?.documentName ?? null,
          localPath: typeof rec.path === "string" ? rec.path : (prior?.localPath ?? null),
          expiresAt: rec.accepted?.expiresAt ?? prior?.expiresAt ?? null,
        });
      } catch {
        // An unreadable record; skip it.
      }
    }),
  );
  // The plugin's own records, written when it published: they win over rr's for the same link.
  for (const rec of await readPublishRecords()) {
    if (!hasShareShape(rec.shareUrl)) continue;
    const prior = out.get(rec.shareUrl);
    out.set(rec.shareUrl, {
      title: rec.question || prior?.title || null,
      documentName: rec.documentName || prior?.documentName || null,
      localPath: rec.path,
      expiresAt: rec.expiresAt ?? prior?.expiresAt ?? null,
    });
  }
  return out;
}

interface DeviceBriefing {
  shareUrl: string;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

type BriefingsReply = NonNullable<ReplyBody<"GET", typeof PATHS.briefings, 200>>;
type ListedBriefing = NonNullable<BriefingsReply["briefings"]>[number];

/** A device listing failure whose text the plugin wrote itself, so Home may show it as it is. */
class ListError extends Error {}

/**
 * Home's text for a failed device listing. Only texts the plugin wrote pass; any other failure, such as a
 * malformed 200 body whose parse error quotes the body (which can echo the credential), is one fixed text.
 */
export function listErrorText(origin: string, error: unknown): string {
  if (error instanceof ListError) return error.message;
  if (error instanceof Error && error.message === REDIRECT_REFUSED) return REDIRECT_REFUSED;
  return `Could not list the reviews on ${origin}.`;
}

async function deviceBriefings(origin: string, paired: readonly string[]): Promise<DeviceBriefing[] | null> {
  const credential = await deviceCredential(origin);
  if (!credential) return null;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  // request() refuses an HTTP redirect with a plain error, which Home shows as its list error.
  const response = await request(reviewUrl(origin, "GET", PATHS.briefings), {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${credential.secret}`,
      "x-subspace-device": credential.deviceId,
    },
    signal: abort.signal,
  }).finally(() => clearTimeout(timer));
  if (!response.ok) {
    // Only the status is told: the body can echo the device credential.
    await response.body?.cancel().catch(() => undefined);
    throw new ListError(`${origin} answered ${response.status}.`);
  }
  const body = await replyJson(response, "GET", PATHS.briefings);
  return (body.briefings ?? [])
    .filter((b): b is ListedBriefing & { shareUrl: string } => isText(b.shareUrl) && isShareUrl(b.shareUrl, paired))
    .map((b) => ({
      shareUrl: b.shareUrl,
      createdAt: b.createdAt ?? null,
      expiresAt: b.expiresAt ?? null,
      revokedAt: b.revokedAt ?? null,
    }));
}

function stateOf(expiresAt: string | null, revokedAt: string | null): HomeRow["state"] {
  if (revokedAt) return "revoked";
  if (expiresAt && Date.parse(expiresAt) < Date.now()) return "expired";
  return "active";
}

/**
 * Whether this computer's credential for `origin` is bound to an account. A credential that is unsafe or
 * that the service says is unbound is not; when the service cannot be asked, it counts, as before.
 */
async function isBound(origin: string): Promise<boolean> {
  let credential;
  try {
    credential = await loadCredential(origin);
  } catch (error) {
    if (error instanceof CredentialError) return false;
    throw error;
  }
  if (!credential) return false;
  return readBinding(origin, credential).catch(() => true);
}

export async function listHome(): Promise<HomeList> {
  // `known`: origins with a credential file, whose links count. `paired`: those bound to an account.
  const [known, local, opened] = await Promise.all([pairedOrigins(), localPublishes(), readOpened()]);
  const boundFlags = await Promise.all(known.map((origin) => isBound(origin).catch(() => true)));
  const paired = known.filter((_, i) => boundFlags[i]);
  const openedBy = new Map(opened.map((o) => [o.shareUrl, o]));
  const errors: string[] = [];
  const listed = new Map<string, DeviceBriefing>();
  await Promise.all(
    known.map(async (origin) => {
      try {
        for (const b of (await deviceBriefings(origin, known)) ?? []) listed.set(b.shareUrl, b);
      } catch (error) {
        errors.push(listErrorText(origin, error));
      }
    }),
  );

  const rows = new Map<string, HomeRow>();
  // The device listing lags up to 60 s, so the local records fill in a share it has not listed yet.
  for (const shareUrl of new Set([...listed.keys(), ...local.keys()])) {
    const b = listed.get(shareUrl);
    const l = local.get(shareUrl);
    const o = openedBy.get(shareUrl);
    const expiresAt = b?.expiresAt ?? l?.expiresAt ?? null;
    const revokedAt = b?.revokedAt ?? null;
    rows.set(shareUrl, {
      shareUrl,
      title: l?.title ?? o?.title ?? null,
      documentName: l?.documentName ?? o?.documentName ?? null,
      localPath: l?.localPath ?? null,
      source: "published",
      createdAt: b?.createdAt ?? null,
      expiresAt,
      revokedAt,
      openedAt: o?.openedAt ?? null,
      state: stateOf(expiresAt, revokedAt),
    });
  }
  for (const o of opened) {
    if (rows.has(o.shareUrl)) continue;
    rows.set(o.shareUrl, {
      shareUrl: o.shareUrl,
      title: o.title,
      documentName: o.documentName,
      localPath: null,
      source: "opened",
      createdAt: null,
      expiresAt: null,
      revokedAt: null,
      openedAt: o.openedAt,
      state: "active",
    });
  }
  // Only review links count: review.spacedock.md and the origins this computer has a credential for now.
  const at = (r: HomeRow) => r.createdAt ?? r.openedAt ?? "";
  return {
    rows: [...rows.values()]
      .filter((row) => isShareUrl(row.shareUrl, known))
      .sort((a, b) => at(b).localeCompare(at(a)) || a.shareUrl.localeCompare(b.shareUrl)),
    paired,
    listError: errors.length ? errors.join("; ") : null,
    fetchedAt: new Date().toISOString(),
  };
}
