import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { reasons } from "../client/reasons";
import { levelReasons } from "../shared/levelReasons";

it("The reader has a disposition for every reason Compass publishes", () => {
  // A coordinated build can compare directly with Compass's Python-generated vocabulary.
  const file = process.env.COMPASS_VOCABULARY;
  const published = file ? JSON.parse(readFileSync(file, "utf8")).levelReasons : levelReasons;
  expect(Object.keys(reasons).sort()).toEqual([...published].sort());
});
