import { expect, it } from "vitest";
import { request } from "../server/request";
import { board } from "./board";

it("The reader sends no browser metadata to Compass", async () => {
  const fake = await board();
  await request(fake.url);
  expect(fake.requests[0].headers.join(" ")).not.toMatch(/sec-fetch|forwarded|via|x-real-ip/i);
});
