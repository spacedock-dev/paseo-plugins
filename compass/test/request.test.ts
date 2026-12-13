import { expect, it, vi } from "vitest";
import { nodeSignal, Peer, PeerChanged, request } from "../server/request";
import { board } from "./board";

it.each([
  "http://127.0.0.1.example.org/",
  "http://127.0.0.2/",
  "https://127.0.0.1/",
  "ftp://127.0.0.1/",
  "http://localhost/",
  "http://user@127.0.0.1/",
  "http://127.1/",
])("The reader cannot send a request to %s", async (url) => {
  const fake = await board();
  const rejected = url.slice(0, -1) + ":" + fake.port + "/";
  await expect(request(rejected)).rejects.toThrow(/^Compass only accepts HTTP requests to 127\.0\.0\.1\.$/);
  expect(fake.requests).toHaveLength(0);
});

it.each([300, 301, 302, 307, 308, 399])("The reader never follows HTTP %i", async (status) => {
  const fake = await board();
  fake.answer = () => ({ status, body: {}, redirect: "/elsewhere" });
  await expect(request(fake.url)).rejects.toThrow("redirect");
  expect(fake.requests).toHaveLength(1);
});

it("The reader keeps success and refusal statuses", async () => {
  const fake = await board();
  for (const status of [200, 299, ...Array.from({ length: 100 }, (_, i) => 400 + i)]) {
    fake.answer = () => ({ status, body: { status } });
    expect(await request(fake.url)).toEqual({ status, body: { status } });
  }
});

it("The reader drops oversized and interrupted replies", async () => {
  const fake = await board();
  fake.answer = () => ({ status: 200, body: "a".repeat(65536) });
  await expect(request(fake.url + "/api/health")).rejects.toThrow("large");
  const controller = new AbortController();
  controller.abort();
  await expect(request(fake.url, undefined, controller.signal)).rejects.toThrow();
});

it.each(["abort", "deadline"])("The reader gets an immediate refusal when a board switches protocols before %s", async mode => {
  const fake = await board();
  fake.answer = () => ({ status: 101, body: {} });
  const controller = new AbortController();
  const cancel = mode === "abort" ? setTimeout(() => controller.abort(), 250) : undefined;
  try {
    const result = await Promise.race([
      request(fake.url + "/api/health", undefined, controller.signal).then(() => "success", (e: Error) => e.message),
      new Promise(resolve => setTimeout(() => resolve("pending"), 1350)),
    ]);
    expect(result).toBe("Unexpected protocol switch");
  } finally {
    clearTimeout(cancel);
  }
});

it("The reader cannot receive an oversized session reply", async () => {
  const fake = await board();
  fake.answer = () => ({ status: 200, body: "a".repeat(4 * 1024 * 1024) });
  await expect(request(fake.url + "/api/paseo/session")).rejects.toThrow("large");
});

it("The reader can interrupt a stalled read before the health or panel deadline", async () => {
  const fake = await board();
  fake.answer = () => ({ status: 200, body: {}, stall: true });
  const timeout = nodeSignal.timeout.bind(nodeSignal);
  vi.spyOn(nodeSignal, "timeout").mockImplementation(ms => timeout(ms === 1000 || ms === 15000 ? 60 : 1000));
  for (const path of ["/api/health", "/api/paseo/session"]) {
    const stopped = request(fake.url + path).then(() => "received", () => "stopped");
    expect(await Promise.race([stopped, new Promise(resolve => setTimeout(() => resolve("pending"), 300))])).toBe("stopped");
  }
  vi.restoreAllMocks();
  const ac = new AbortController();
  const pending = request(fake.url, undefined, ac.signal);
  await vi.waitFor(() => expect(fake.requests.at(-1)?.path).toBe("/"));
  ac.abort();
  await expect(pending).rejects.toThrow();
});

it("The reader gets the admission status even when the board sends no JSON", async () => {
  const fake = await board();
  fake.answer = () => ({ status: 403, body: undefined });
  expect(await request(fake.url)).toEqual({ status: 403, body: null });
});

it("The reader cannot send a private body without a verified connection", async () => {
  const fake = await board();
  await expect(request(fake.url, { goal: "edit" })).rejects.toBeInstanceOf(PeerChanged);
  const peer = new Peer();
  try {
    await expect(request(fake.url, { goal: "edit" }, undefined, peer)).rejects.toBeInstanceOf(PeerChanged);
  } finally {
    peer.destroy();
  }
  expect(fake.requests).toHaveLength(0);
});
