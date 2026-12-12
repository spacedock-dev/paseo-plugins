import { expect, it, vi } from "vitest";
import { request } from "../server/request";

const local = "http://127.0.0.1:8080/";

it.each([
  "http://127.0.0.1.example.org/",
  "http://127.0.0.2/",
  "https://127.0.0.1/",
  "ftp://127.0.0.1/",
])("keeps the user's request from reaching %s", async (url) => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  await expect(request(url)).rejects.toThrow("127.0.0.1");
  expect(send).not.toHaveBeenCalled();
});

it("refuses a redirect even when the host hides its status", async () => {
  const opaque = Object.defineProperty(Response.error(), "type", { value: "opaqueredirect" });
  const send = vi.fn().mockResolvedValue(opaque);
  vi.stubGlobal("fetch", send);
  await expect(request(local)).rejects.toThrow("redirect");
  expect(send).toHaveBeenCalledExactlyOnceWith(local, { redirect: "manual" });
});

it.each([300, 301, 302, 307, 308, 399])("refuses HTTP %i and cancels the response body", async (status) => {
  const response = new Response("redirect", { status });
  const cancel = vi.spyOn(response.body!, "cancel");
  const send = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", send);
  await expect(request(local, { redirect: "follow" })).rejects.toThrow("redirect");
  expect(send).toHaveBeenCalledExactlyOnceWith(local, { redirect: "manual" });
  expect(cancel).toHaveBeenCalledOnce();
});

it("returns the original success and client error responses to the caller", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  for (const status of [200, 299, ...Array.from({ length: 100 }, (_, i) => 400 + i)]) {
    const response = new Response(null, { status });
    send.mockResolvedValueOnce(response);
    await expect(request(local), `HTTP ${status}`).resolves.toBe(response);
  }
});
