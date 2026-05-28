import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // eslint-config-next ships with jsx-a11y rules at sensible defaults
    // ("warn" on most). Bumping them here ran into a flat-config quirk
    // where the plugin loaded in eslint-config-next isn't resolvable from
    // a sibling config object. Default severities are fine — adjust later
    // if false-negatives surface in real PRs.
    rules: {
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
  {
    // Playwright fixtures destructure a `use` parameter that the
    // react-hooks plugin misreads as the React `use()` hook. The e2e
    // tree is not React — turn the hook rules off there.
    files: ["e2e/**/*.ts"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    ".open-next/**",          // OpenNext build artifacts (minified bundles)
    ".wrangler/**",           // wrangler dev/build temp bundles
    "out/**",
    "build/**",
    "node_modules/**",
    "next-env.d.ts",
    "coverage/**",
    "migrations-out/**",      // Generated SQL dumps
    // Supabase Edge Functions are Deno code, not Node — checked by `deno
    // check` at deploy time. Skip in the Node ESLint pipeline.
    "supabase/functions/**",
  ]),
]);

export default eslintConfig;
