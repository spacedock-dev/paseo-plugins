import { createServer } from "node:http";
import { once } from "node:events";
import { onTestFinished } from "vitest";

export type Reply = { status: number; body: unknown; redirect?: string; close?: boolean; stall?: boolean; wait?: Promise<void> };

export const unchangedCopy = { ok: true, registered: false, unchanged: true };

export async function board() {
  const requests: { path: string; method: string; headers: string[]; raw: string; local?: string; socket?: number }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const path = request.url!;
    requests.push({ path, method: request.method!, headers: request.rawHeaders,
      socket: request.socket.remotePort, local: request.socket.localAddress, raw: Buffer.concat(chunks).toString() });
    const reply = fake.answer(path);
    await reply.wait;
    if (reply.stall) return;
    const marked = request.httpVersion === "1.1" && request.headers["x-compass-client"] === "paseo" &&
      request.headers.connection === "keep-alive" && request.headers.host === "127.0.0.1:" + fake.port &&
      !Object.keys(request.headers).some(name => /^(origin|user-agent|sec-fetch-|forwarded|via|x-real-ip|x-forwarded-)/.test(name)) &&
      (request.method !== "GET" || !chunks.length);
    const body = JSON.stringify(reply.body);
    response.writeHead(reply.status, {
      ...(body !== undefined && { "Content-Length": Buffer.byteLength(body) }),
      Connection: marked && !reply.close ? "keep-alive" : "close",
      "Content-Type": "application/json",
      ...(reply.status === 101 && { Connection: "Upgrade", Upgrade: "test" }),
      ...(reply.redirect && { Location: reply.redirect }),
    });
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const port = address.port;
  const fake = {
    port, requests, disconnect: () => server.closeAllConnections(), url: `http://127.0.0.1:${port}`,
    answer: (_path: string): Reply => ({ status: 200, body: { ok: true, port, pid: 10, started: 123, version: "3.8.1" } }),
  };
  return fake;
}
