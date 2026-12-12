import { expect, it, vi } from "vitest";
import { request } from "../server/request";

it("keeps the user's requests on 127.0.0.1 even when Compass redirects", async () => {
  const remote = "http://127.0.0.1.example.org/";
  const local = "http://127.0.0.1:8080/";
  const send = vi.fn().mockResolvedValue(Response.redirect(remote));
  vi.stubGlobal("fetch", send);

  await expect(request(remote)).rejects.toThrow("127.0.0.1");
  await expect(request("ftp://127.0.0.1/")).rejects.toThrow("127.0.0.1");
  expect(send).not.toHaveBeenCalled();

  await expect(request(local, { redirect: "follow" })).rejects.toThrow("redirect");
  expect(send).toHaveBeenCalledExactlyOnceWith(local, { redirect: "manual" });

  const ok = new Response("ready");
  send.mockResolvedValueOnce(ok);
  await expect(request(local)).resolves.toBe(ok);
});
