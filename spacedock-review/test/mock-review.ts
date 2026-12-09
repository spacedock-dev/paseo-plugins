// A local mock of a Spacedock Review service for the pairing and publishing tests: a real node:http server
// on 127.0.0.1, reached through a fetch stub that sends https://review.example to it. It never contacts
// anything else. Every credential, code and link here is made up.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

export const MOCK_ORIGIN = "https://review.example";

export interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  /** performance.now() when the request arrived. */
  at: number;
}

export interface Answer {
  status: number;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}

type Override = (req: Recorded, count: number) => Answer | undefined | Promise<Answer | undefined>;

interface Intent {
  handle: string;
  uri: string;
  code: string;
  deviceId: string;
  key: string;
  tuple: string;
  status: string;
  terminal: boolean;
  phase: "approval" | "binding";
  reason?: string;
  deviceCode?: string;
}

interface Room {
  roomId: string;
  shareUrl: string;
  deviceId: string;
  versions: Array<{ briefingId: string; manifest: unknown }>;
  gone?: "revoked" | "expired";
}

const b32 = (n: number) => {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return Array.from(randomBytes(n), (b) => alphabet[b & 31]).join("");
};
const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

export class MockReview {
  readonly requests: Recorded[] = [];
  readonly overrides = new Map<string, Override>();
  readonly counts = new Map<string, number>();
  /** Route → how many more answers to drop after doing the work (a 503 goes back instead). */
  readonly lose = new Map<string, number>();
  /** deviceId → bound account email (absent: not bound). */
  readonly bound = new Map<string, string>();
  readonly intents = new Map<string, Intent>();
  readonly rooms = new Map<string, Room>();
  private readonly idem = new Map<string, { digest: string; answer: Answer }>();
  private readonly accepted = new Map<string, { room: Room; version: number }>();
  /** The credential of each device seen, to check the secret. */
  readonly secrets = new Map<string, string>();
  /** expires_in of a new pairing request, in seconds. */
  intentExpiresIn = 540;
  capabilities = ["browser-armed-agent-pairing-v1", "browser-unnamed-agent-pairing-v1"];
  server!: Server;
  port = 0;

  /** `origin` is the https address the fetch stub sends here; nothing else is reachable while it runs. */
  constructor(readonly origin: string = MOCK_ORIGIN) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
    const real = globalThis.fetch;
    const local = `http://127.0.0.1:${this.port}`;
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(`${this.origin}/`)) throw new TypeError(`test fetch refused ${url}`);
      return real(local + url.slice(this.origin.length), init);
    });
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Route key: "METHOD /path" with ids replaced, e.g. "POST /api/room/:id/briefing". */
  on(route: string, override: Override): void {
    this.overrides.set(route, override);
  }

  calls(route: string): Recorded[] {
    return this.requests.filter((r) => routeOf(r.method, r.path) === route);
  }

  /** The person presses Pair on the page for the open request. */
  approve(): void {
    for (const intent of this.intents.values()) {
      if (!intent.terminal && intent.phase === "approval") {
        intent.status = "approved";
        intent.phase = "binding";
      }
    }
  }

  endIntent(status: string, reason: string): void {
    for (const intent of this.intents.values()) {
      if (!intent.terminal) Object.assign(intent, { status, reason, terminal: true });
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const recorded: Recorded = {
      method: req.method ?? "GET",
      path: req.url ?? "/",
      headers: req.headers,
      body: Buffer.concat(chunks),
      at: performance.now(),
    };
    this.requests.push(recorded);
    const route = routeOf(recorded.method, recorded.path);
    const count = (this.counts.get(route) ?? 0) + 1;
    this.counts.set(route, count);
    let answer = await this.overrides.get(route)?.(recorded, count);
    answer ??= await this.default(route, recorded);
    const lost = this.lose.get(route) ?? 0;
    if (lost > 0) {
      this.lose.set(route, lost - 1);
      answer = { status: 503, body: { error: "writes are paused; try again shortly" } };
    }
    res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
    res.end(answer.raw ?? (answer.body === undefined ? "" : JSON.stringify(answer.body)));
  }

  private device(req: Recorded): string | null {
    const id = req.headers["x-subspace-device"];
    const auth = req.headers.authorization;
    if (typeof id !== "string" || typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
    const secret = auth.slice(7);
    const known = this.secrets.get(id);
    if (known && known !== secret) return null;
    this.secrets.set(id, secret);
    return id;
  }

  private form(req: Recorded): URLSearchParams {
    return new URLSearchParams(req.body.toString("utf8"));
  }

  private intentBody(i: Intent, extra: Record<string, unknown> = {}) {
    return {
      intent_uri: i.uri,
      intent_handle: i.handle,
      user_code: i.code,
      pairing_mode: "browser-unnamed-agent-pairing-v1",
      status: i.status,
      terminal: i.terminal,
      expires_in: this.intentExpiresIn,
      interval: 5,
      deadline_phase: i.phase,
      ...(i.reason ? { reason: i.reason } : {}),
      ...extra,
    };
  }

  private async default(route: string, req: Recorded): Promise<Answer> {
    const origin = this.origin;
    if (route === "GET /.well-known/oauth-authorization-server") {
      return {
        status: 200,
        body: {
          issuer: origin,
          device_authorization_endpoint: `${origin}/api/pair/device_authorization`,
          token_endpoint: `${origin}/api/pair/token`,
          revocation_endpoint: `${origin}/api/pair/cancel`,
          binding_endpoint: `${origin}/api/device/binding`,
          grant_types_supported: ["authorization_code", "urn:ietf:params:oauth:grant-type:device_code"],
          scopes_supported: ["pair"],
          token_endpoint_auth_methods_supported: ["subspace_device_credential"],
          subspace_pairing_capabilities_supported: this.capabilities,
        },
      };
    }
    const device = this.device(req);
    if (!device) return { status: 401, body: { error: "device credential required" } };
    switch (route) {
      case "GET /api/device/binding":
        return { status: 200, body: { bound: this.bound.has(device) } };
      case "POST /api/device/binding": {
        const token = this.form(req).get("access_token") ?? "";
        const intent = [...this.intents.values()].find((i) => `at_${i.handle}` === token);
        if (!intent) return { status: 401, body: { error: "invalid_token" } };
        const already = this.bound.has(device);
        this.bound.set(device, "demo@example.com");
        Object.assign(intent, { status: "bound", reason: "bound", terminal: true });
        return { status: 200, body: { bound: true, already } };
      }
      case "POST /api/pair/intent": {
        const key = String(req.headers["idempotency-key"] ?? "");
        if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key)) return { status: 400, body: { error: "invalid_request" } };
        const tuple = req.body.toString("utf8");
        const same = [...this.intents.values()].find((i) => i.key === key);
        if (same) {
          if (same.tuple !== tuple) return { status: 409, body: { error: "idempotency_key_reused" } };
          return { status: 200, body: this.intentBody(same) };
        }
        if ([...this.intents.values()].some((i) => i.deviceId === device && !i.terminal)) {
          return { status: 409, body: { error: "request_pending" } };
        }
        const handle = `${randomBytes(31).toString("base64url").slice(0, 42)}A`;
        const intent: Intent = {
          handle,
          uri: `${origin}/pair/intent/${randomBytes(24).toString("base64url")}`,
          code: "BCDF-GHJK",
          deviceId: device,
          key,
          tuple,
          status: "awaiting_approval",
          terminal: false,
          phase: "approval",
        };
        this.intents.set(handle, intent);
        return { status: 201, body: this.intentBody(intent) };
      }
      case "POST /api/pair/intent/status": {
        const intent = this.intents.get(this.form(req).get("intent_handle") ?? "");
        if (!intent) return { status: 400, body: { error: "invalid_grant" } };
        const { status, terminal, phase, reason } = intent;
        return {
          status: 200,
          body: { status, terminal, deadline_phase: phase, expires_in: 500, interval: 5, ...(reason ? { reason } : {}) },
        };
      }
      case "POST /api/pair/cancel": {
        const intent = this.intents.get(this.form(req).get("intent_handle") ?? "");
        if (intent && !intent.terminal) Object.assign(intent, { status: "cancelled", reason: "client_stopped", terminal: true });
        return { status: 200, body: { ok: true } };
      }
      case "POST /api/pair/device_authorization": {
        const intent = this.intents.get(this.form(req).get("intent_handle") ?? "");
        if (!intent || intent.status !== "approved") return { status: 409, body: { error: "intent_not_started" } };
        intent.deviceCode = `dc_${intent.handle}`;
        return {
          status: 200,
          body: {
            device_code: intent.deviceCode,
            user_code: intent.code,
            verification_uri: `${origin}/pair`,
            expires_in: 300,
            interval: 5,
            pairing_mode: "browser-unnamed-agent-pairing-v1",
            intent_handle: intent.handle,
            deadline_phase: "binding",
          },
        };
      }
      case "POST /api/pair/token": {
        const code = this.form(req).get("device_code");
        const intent = [...this.intents.values()].find((i) => i.deviceCode && i.deviceCode === code);
        if (!intent) return { status: 400, body: { error: "invalid_grant" } };
        return {
          status: 200,
          body: {
            access_token: `at_${intent.handle}`,
            token_type: "Bearer",
            expires_in: 120,
            scope: "pair",
            account: { email: "demo@example.com", name: "Demo" },
            pairing_mode: "browser-unnamed-agent-pairing-v1",
            intent_handle: intent.handle,
          },
        };
      }
      case "POST /api/briefing":
        return this.publish(req, device, null);
      case "POST /api/room/:id/briefing":
        return this.publish(req, device, decodeURIComponent(req.path.split("/")[3]));
      case "GET /api/briefing/:id/acceptance": {
        const id = decodeURIComponent(req.path.split("/")[3]);
        const hit = this.accepted.get(id);
        if (!hit || hit.room.deviceId !== device) return { status: 404, body: { error: "not found" } };
        const v = hit.room.versions[hit.version - 1];
        return {
          status: 200,
          body: {
            roomId: hit.room.roomId,
            briefingId: id,
            baseBriefingId: hit.version > 1 ? hit.room.versions[hit.version - 2].briefingId : null,
            version: hit.version,
            shareUrl: hit.room.shareUrl,
            expiresAt: "2027-01-01T00:00:00.000Z",
            roomExpiresAt: "2027-01-01T00:00:00.000Z",
            manifest: v.manifest,
          },
        };
      }
      case "GET /api/briefings":
        return {
          status: 200,
          body: {
            briefings: [...this.rooms.values()]
              .filter((r) => r.deviceId === device)
              .map((r) => ({ shareUrl: r.shareUrl, createdAt: "2026-12-09T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", revokedAt: null })),
          },
        };
      default:
        return { status: 404, body: { error: "not found" } };
    }
  }

  private async publish(req: Recorded, device: string, roomId: string | null): Promise<Answer> {
    const key = String(req.headers["idempotency-key"] ?? "");
    if (!/^(?!\.{1,2}$)[A-Za-z0-9._~:-]{1,128}$/.test(key)) return { status: 400, body: { error: "Idempotency-Key required" } };
    const digest = sha(req.body);
    const prior = this.idem.get(key);
    if (prior) {
      if (prior.digest !== digest) {
        return { status: 409, body: { error: "Idempotency-Key already used for another request" } };
      }
      return prior.answer.status === 201 ? { ...prior.answer, status: 200 } : prior.answer;
    }
    const form = (await new Request("http://x/", {
      method: "POST",
      headers: { "content-type": String(req.headers["content-type"]) },
      body: req.body,
    }).formData()) as unknown as { get(name: string): string | Blob | null };
    const manifestText = await partText(form.get("manifest"));
    const briefingText = await partText(form.get("briefing"));
    const manifest = JSON.parse(manifestText) as { briefingSha256: string; files: Array<{ artifactId: string; uri: string; rev: string; size: number }> };
    const briefing = JSON.parse(briefingText) as { id: string; question: string; artifacts: unknown[] };
    if (manifest.briefingSha256 !== `sha256:${sha(briefingText)}`) return { status: 422, body: { error: "briefing digest mismatch" } };
    for (const file of manifest.files) {
      const part = form.get(file.artifactId);
      if (!(part instanceof Blob)) return { status: 422, body: { error: "missing artifact part" } };
      const bytes = Buffer.from(await part.arrayBuffer());
      if (`sha256:${sha(bytes)}` !== file.rev || bytes.length !== file.size) return { status: 422, body: { error: "artifact digest mismatch" } };
    }
    if (!/^briefing:[0-9a-f]{32}$/.test(briefing.id) || !briefing.question.trim()) return { status: 422, body: { error: "bad briefing" } };
    let answer: Answer;
    if (roomId === null) {
      const room: Room = {
        roomId: `room_${b32(12)}`,
        shareUrl: `${this.origin}/r/${b32(16)}`,
        deviceId: device,
        versions: [{ briefingId: briefing.id, manifest }],
      };
      this.rooms.set(room.roomId, room);
      this.accepted.set(briefing.id, { room, version: 1 });
      answer = {
        status: 201,
        body: { briefingId: briefing.id, shareUrl: room.shareUrl, expiresAt: "2027-01-01T00:00:00.000Z", retention: { ms: 1, source: "default" }, roomId: room.roomId, version: 1 },
      };
    } else {
      const room = this.rooms.get(roomId);
      if (!room) return { status: 404, body: { error: "room not found" } };
      if (room.gone === "revoked") return { status: 403, body: { error: "room is revoked" } };
      if (room.gone === "expired") return { status: 410, body: { code: "ROOM_EXPIRED", error: "room has expired" } };
      if (room.deviceId !== device) return { status: 403, body: { error: "caller is not the room publisher" } };
      const base = form.get("baseBriefingId");
      const latest = room.versions.at(-1)!;
      if (base !== latest.briefingId) {
        return {
          status: 409,
          body: {
            code: "STALE_BASE",
            baseBriefingId: base,
            latest: { roomId, briefingId: latest.briefingId, version: room.versions.length, shareUrl: room.shareUrl },
          },
        };
      }
      room.versions.push({ briefingId: briefing.id, manifest });
      this.accepted.set(briefing.id, { room, version: room.versions.length });
      answer = {
        status: 201,
        body: { roomId, briefingId: briefing.id, baseBriefingId: base, version: room.versions.length, shareUrl: room.shareUrl, expiresAt: "2027-01-01T00:00:00.000Z" },
      };
    }
    this.idem.set(key, { digest, answer });
    return answer;
  }
}

async function partText(part: string | Blob | null): Promise<string> {
  if (part === null) return "";
  return typeof part === "string" ? part : Buffer.from(await part.arrayBuffer()).toString("utf8");
}

export function routeOf(method: string, path: string): string {
  const p = path.split("?")[0];
  if (/^\/api\/room\/[^/]+\/briefing$/.test(p)) return `${method} /api/room/:id/briefing`;
  if (/^\/api\/briefing\/[^/]+\/acceptance$/.test(p)) return `${method} /api/briefing/:id/acceptance`;
  return `${method} ${p}`;
}
