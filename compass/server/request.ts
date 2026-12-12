import { request as httpRequest } from "node:http";

// The shared tsconfig also loads React Native's narrower AbortSignal declarations.
export const nodeSignal = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(ms: number): AbortSignal;
};

export type Reply = { status: number; body: unknown };

// Node fetch adds browser metadata even on loopback. Use a direct socket with
// explicit framing and no proxy, cookies, retries or redirect handling.
export async function request(url: string, json?: object, signal?: AbortSignal): Promise<Reply> {
  const target = new URL(url);
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/.test(url) || target.hostname !== "127.0.0.1") {
    throw new Error("Compass only accepts HTTP requests to 127.0.0.1.");
  }

  const port = Number(target.port || 80);
  const health = target.pathname === "/api/health";
  const limit = health ? 65536 : 4 * 1024 * 1024;
  const data = json && Buffer.from(JSON.stringify(json));
  const timeout = nodeSignal.timeout(health ? 1000 : 15000);
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = httpRequest({
      agent: false, hostname: "127.0.0.1", port, path: target.pathname + target.search,
      signal: signal ? nodeSignal.any([signal, timeout]) : timeout,
      method: data ? "POST" : "GET",
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(data && { "Content-Type": "application/json", "Content-Length": data.length }),
      },
    }, resolve);
    req.once("error", reject);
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
