const globals = require("globals");

// Correctness checks for the existing CommonJS server and browser scripts.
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
  { ignores: ["node_modules/**", "coverage/**", "playwright-report/**", "test-results/**"] },
  {
    files: ["**/*.js", "**/*.cjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: globals.node },
    rules,
  },
  {
    files: ["public/**/*.js"],
    languageOptions: { sourceType: "script", globals: globals.browser },
  },
];
