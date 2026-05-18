import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // eslint-config-next already loads jsx-a11y — just upgrade rule severities here
    rules: {
      "jsx-a11y/alt-text": "error",
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-proptypes": "error",
      "jsx-a11y/aria-unsupported-elements": "error",
      "jsx-a11y/label-has-associated-control": "warn",
      "jsx-a11y/anchor-has-content": "warn",
      "jsx-a11y/heading-has-content": "warn",
      // Allow `_foo` as the universal "intentionally unused" prefix —
      // matches the convention already used in mock signatures across
      // __tests__/. Plays nice with the no-unused-vars rule that Next ships.
      "@typescript-eslint/no-unused-vars": ["warn", {
        argsIgnorePattern:        "^_",
        varsIgnorePattern:        "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Supabase Edge Functions are Deno code, not Node — checked by `deno
    // check` at deploy time. Skip in the Node ESLint pipeline.
    "supabase/functions/**",
  ]),
]);

export default eslintConfig;
