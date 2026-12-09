import { defineConfig } from "vitest/config";

const API_DRIFT = "test/api-drift.test.ts";

export default defineConfig({
  test: {
    environment: "node",
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    // Two groups, run one after the other. The API drift test typechecks the server code many times and
    // spawns the type generator, which takes every core for a while; beside the other files it starved the
    // CPU-bound ones past their time limits. It runs alone, after them.
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["test/**/*.test.ts"], exclude: [API_DRIFT], sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: { name: "api-drift", include: [API_DRIFT], sequence: { groupOrder: 1 } },
      },
    ],
  },
});
