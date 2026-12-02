const globals = require("globals");

// Correctness checks only (no style rules: Prettier-style formatting is not enforced here).
// CommonJS server code, ESM configs/e2e, and the React client (JSX) each get their own language options.
const rules = {
  "no-undef": "error",
  "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
  "no-unreachable": "error",
  "no-dupe-args": "error",
  "no-dupe-keys": "error",
  "no-constant-condition": "error",
  "valid-typeof": "error",
};

module.exports = [
  { ignores: ["node_modules/**", "coverage/**", "dist/**", "playwright-report/**", "test-results/**", "coverage-ui/**", ".test-artifacts/**"] },
  {
    // Express server, Node test files and fixtures: CommonJS.
    files: ["**/*.js", "**/*.cjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: globals.node },
    rules,
  },
  {
    // ESM: Vite/Vitest/Playwright configs, Playwright specs and the evidence script. Specs run page.evaluate
    // callbacks in the browser, so browser globals are allowed there too.
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: { ...globals.node, ...globals.browser } },
    rules,
  },
  {
    // React client and its Vitest UI tests: ESM + JSX in the browser. `React` stays imported for JSX namespaces
    // and StrictMode, so it is never reported as unused.
    files: ["client/**/*.js", "client/**/*.jsx", "tests/ui/**/*.js", "tests/ui/**/*.jsx"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: { ...rules, "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", varsIgnorePattern: "^React$" }] },
  },
];
