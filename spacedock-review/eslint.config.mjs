// Lint: typescript-eslint's recommended rules plus the two classic React hooks rules. Kept small on
// purpose; typecheck (tsc --noEmit) covers types.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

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
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
  {
    // The design capture scripts pass functions into the browser page, where localStorage and getComputedStyle exist.
    files: ["design/capture/**/*.mjs"],
    languageOptions: { globals: { localStorage: "readonly", getComputedStyle: "readonly" } },
  },
);
