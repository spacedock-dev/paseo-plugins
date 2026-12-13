import { Agent, request as httpRequest } from "node:http";

// The shared tsconfig also loads React Native's narrower AbortSignal declarations.
export const nodeSignal = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(ms: number): AbortSignal;
};

export type Reply = { status: number; body: unknown };

export class PeerChanged extends Error {}

// One private agent per action. Once health selects the board, even Node's
// connection pool cannot silently open a replacement socket for a write.
export class Peer extends Agent {
  constructor() {
    super({ keepAlive: true });
  }

  pin() {
    this.createConnection = () => { throw new PeerChanged(); };
  }
}

// Node fetch adds browser metadata even on loopback. Use a direct socket with
// explicit framing and no proxy, cookies, retries or redirect handling.
export async function request(url: string, json?: object, signal?: AbortSignal, peer?: Peer): Promise<Reply> {
  const target = new URL(url);
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/.test(url) || target.hostname !== "127.0.0.1") {
    throw new Error("Compass only accepts HTTP requests to 127.0.0.1.");
  }

  if (json && !peer) throw new PeerChanged();
  const port = Number(target.port || 80);
  const health = target.pathname === "/api/health";
  const limit = health ? 65536 : 4 * 1024 * 1024;
  const data = json && Buffer.from(JSON.stringify(json));
  const timeout = nodeSignal.timeout(health ? 1000 : 15000);
  const deadline = signal ? nodeSignal.any([signal, timeout]) : timeout;
  if (deadline.aborted) throw new Error("Request cancelled");
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = httpRequest({
      agent: peer ?? false, hostname: "127.0.0.1", port, path: target.pathname + target.search,
      signal: deadline,
      method: data ? "POST" : "GET",
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(peer && { "X-Compass-Client": "paseo", Connection: "keep-alive" }),
        ...(data && { "Content-Type": "application/json", "Content-Length": data.length }),
      },
    }, resolve);
    req.once("error", reject);
    req.once("upgrade", (_, socket) => {
      socket.destroy();
      reject(new Error("Unexpected protocol switch"));
    });
    req.once("close", () => reject(new Error("Connection closed before a reply")));
    if (data && !req.reusedSocket) {
      reject(new PeerChanged());
      req.destroy();
      return;
    }
    req.end(data);
  });
  const status = response.statusCode!;
  if (status >= 300 && status < 400) {
    response.destroy();
    throw new Error("Compass refused an HTTP redirect.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) throw new Error("Compass reply too large");
    chunks.push(chunk);
  }
  // Admission refusals and old boards can return plain text or an empty body.
  try {
    return { status, body: JSON.parse(Buffer.concat(chunks).toString()) };
  } catch {
    return { status, body: null };
  }
}
