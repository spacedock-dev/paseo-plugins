// Lint: typescript-eslint's recommended rules plus the two classic React hooks rules. Kept small on
// purpose; typecheck (tsc --noEmit) covers types.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const FETCH_MESSAGE = "Use request() in request.ts; plugin requests must refuse HTTP redirects.";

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
    // Only the server request helper may call fetch.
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
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
);
