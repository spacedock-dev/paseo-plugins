// Lint: typescript-eslint's recommended rules plus the two classic React hooks rules. Kept small on
// purpose; typecheck (tsc --noEmit) covers types.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const FETCH_MESSAGE = "Use request() in relay.ts; plugin requests must refuse HTTP redirects.";

/**
 * What the fetch ban below covers. scripts/check-plugin.mjs reads this too, and fails when a bundled file
 * is one the ban does not lint, so lint coverage always includes everything that ships.
 */
export const FETCH_BAN = {
  /** Source extensions the ban lints. */
  extensions: ["ts", "tsx", "mts", "cts", "js", "mjs", "cjs"],
  /** Folders ESLint does not read at all. */
  ignoredDirs: ["node_modules/", "dist/", ".vitest/", "coverage/"],
  /** Linted, but not by the ban: tests (they mock fetch) and the exact tool config files. */
  testDir: "test/",
  toolConfig: ["eslint.config.mjs", "vitest.config.mts"],
};

export default tseslint.config(
  { ignores: FETCH_BAN.ignoredDirs },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // TypeScript already reports undefined names, with knowledge of globals and types.
      "no-undef": "off",
    },
  },
  {
    // Every plugin request must refuse HTTP redirects, so only the two files that make requests may call
    // fetch: relay.ts (through its request()) and home.ts. test/redirects.test.ts checks those two calls.
    // Covers every source file in the package, shipped or not; only tests and the tool config files are left out.
    files: [`**/*.{${FETCH_BAN.extensions.join(",")}}`],
    ignores: [`${FETCH_BAN.testDir}**`, ...FETCH_BAN.toolConfig],
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: FETCH_MESSAGE }],
      "no-restricted-properties": [
        "error",
        ...["globalThis", "window", "self", "global"].map((object) => ({ object, property: "fetch", message: FETCH_MESSAGE })),
      ],
    },
  },
  {
    files: ["server/relay.ts", "server/home.ts"],
    rules: { "no-restricted-globals": "off", "no-restricted-properties": "off" },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
  {
    // The design capture scripts pass functions into the browser page, where localStorage and getComputedStyle exist.
    files: ["design/capture/**/*.mjs"],
    languageOptions: { globals: { localStorage: "readonly", getComputedStyle: "readonly" } },
  },
);
