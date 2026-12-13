import { createServer } from "node:http";
import { once } from "node:events";
import { onTestFinished } from "vitest";

export type Reply = { status: number; body: unknown; redirect?: string; close?: boolean; stall?: boolean };

export async function board() {
  const requests: { path: string; method: string; headers: string[]; raw: string; local?: string; socket?: number }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const path = request.url!;
    requests.push({ path, method: request.method!, headers: request.rawHeaders,
      socket: request.socket.remotePort, local: request.socket.localAddress, raw: Buffer.concat(chunks).toString() });
    const reply = fake.answer(path);
    if (reply.stall) return;
    response.writeHead(reply.status, {
      "Content-Type": "application/json",
      ...(reply.status === 101 && { Connection: "Upgrade", Upgrade: "test" }),
      ...(reply.close && { Connection: "close" }),
      ...(reply.redirect && { Location: reply.redirect }),
    });
    response.end(JSON.stringify(reply.body));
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
    answer: (_path: string): Reply => ({ status: 200, body: { ok: true, port, pid: 10, started: 123, version: "3.8.0" } }),
  };
  return fake;
}
