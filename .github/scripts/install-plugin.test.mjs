import assert from "node:assert/strict";
import { test } from "node:test";

import { isRunning, minimumPaseo } from "./install-plugin.mjs";

test("minimumPaseo reads the version from a >=X.Y.Z requirement", () => {
  assert.equal(minimumPaseo(">=0.19.1"), "0.19.1");
  assert.equal(minimumPaseo(">= 1.2.3 "), "1.2.3");
});

test("minimumPaseo rejects anything but a >=X.Y.Z minimum, saying so", () => {
  for (const requirement of ["^0.19.1", "0.19.1", ">=0.19", ">=0.19.1 <0.20.0", "*", ">0.19.1"]) {
    assert.throws(() => minimumPaseo(requirement), {
      message: `paseo-plugin.json requirements.paseo is "${requirement}"; the install test needs a minimum in the form ">=X.Y.Z"`,
    });
  }
});

test("minimumPaseo rejects a missing requirement, saying so", () => {
  assert.throws(() => minimumPaseo(undefined), /has no requirements\.paseo/);
});

test("isRunning passes only a running row with no error", () => {
  assert.equal(isRunning({ id: "a", status: "running" }), true);
  assert.equal(isRunning({ id: "a", status: "failed", error: "boom" }), false);
  assert.equal(isRunning({ id: "a", status: "running", error: "boom" }), false);
  assert.equal(isRunning({ id: "a", status: "stopped" }), false);
  assert.equal(isRunning(undefined), false);
});
