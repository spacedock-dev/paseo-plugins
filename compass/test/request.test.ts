import { expect, it } from "vitest";
import { request } from "../server/request";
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
  await expect(request(url)).rejects.toThrow("127.0.0.1");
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
