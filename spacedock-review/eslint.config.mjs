// Lint: typescript-eslint's recommended rules plus the two classic React hooks rules. Kept small on
// purpose; typecheck (tsc --noEmit) covers types.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const FETCH_MESSAGE = "Use request() in relay.ts; plugin requests must refuse HTTP redirects.";

export default tseslint.config(
  { ignores: ["node_modules/", "dist/", ".vitest/", "coverage/"] },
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
    // Covers every source file in the package, shipped or not; only tests and tool config are left out.
    files: ["**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
    ignores: ["test/**", "*.config.{ts,mts,cts,js,mjs,cjs}"],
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
