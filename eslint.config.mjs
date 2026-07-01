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
      // Eval-family: prevent dynamic code execution. Next.js defaults block
      // most eval usage at the bundler level, but explicit rules catch edge
      // cases in lib/ code before they reach the bundler.
      "no-eval":          "error",
      "no-implied-eval":  "error",
      "no-new-func":      "error",
      "no-with":          "error",
      // Project rule (CLAUDE.md → Logging): no raw console.* in app code.
      // All logging goes through `logger` in lib/log.ts so we can swap in
      // Sentry/OTel later without touching call sites. lib/log.ts itself is
      // the only allow-listed caller — see the per-file override below.
      "no-console": "error",
      // Project rule (docs/scale-roadmap.md → the ledger "seam"): the
      // transactions ledger is the one store that has to move at scale, so all
      // access must funnel through lib/db/ledger.ts (ledgerForUser /
      // allLedgerShards) — the single swap point for sharding / migrating off
      // a single D1. ERROR as of 2026-06-05: the ~150-call-site backlog has been
      // fully drained onto the seam, so the "swap is one file" promise now holds.
      // Any NEW direct `env.DB_LEDGER` access is a regression that would silently
      // bypass BUCKET_MAP. Matches property access only, so the binding's TYPE
      // declarations (DB_LEDGER: D1Database) and DB_LEDGER_ID are unaffected;
      // lib/db/ledger.ts and tests are exempt (overrides below).
      "no-restricted-syntax": ["error",
        {
          selector: "MemberExpression[property.name='DB_LEDGER']",
          message:
            "Reach the transactions ledger via ledgerForUser(userId, env) or allLedgerShards(env) from lib/db/ledger.ts — not env.DB_LEDGER directly. It's the single swap point for future ledger sharding/migration (docs/scale-roadmap.md).",
        },
        // Design-system rule (CLAUDE.md → Brand; logo/BRAND.md "don't recolor
        // outside the palette"): never hardcode a hex color in a className —
        // use a brand token utility (bg-brand-green, text-danger, …). Tokens
        // come from @theme / lib/brand.ts so a brand change is one edit. Inline
        // `style={{}}` hex is still allowed for data-viz (chart series colors).
        {
          selector: "JSXAttribute[name.name='className'] Literal[value=/#[0-9a-fA-F]{6}/]",
          message:
            "No hardcoded hex in className — use a brand token utility (lib/brand.ts / app/globals.css @theme; see logo/BRAND.md).",
        },
        {
          selector: "JSXAttribute[name.name='className'] TemplateElement[value.cooked=/#[0-9a-fA-F]{6}/]",
          message:
            "No hardcoded hex in className — use a brand token utility (lib/brand.ts / app/globals.css @theme; see logo/BRAND.md).",
        },
      ],
    },
  },
  {
    // The ledger resolver is the ONE place raw DB_LEDGER access is correct —
    // it IS the seam.
    files: ["lib/db/ledger.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // The logger modules are the one place raw console.* is allowed —
    // lib/log.ts routes structured JSON through console.{debug,info,warn,error}
    // (server / Workers tail); lib/log-client.ts is its browser counterpart,
    // mirroring a console.error line alongside the Sentry capture.
    files: ["lib/log.ts", "lib/log-client.ts"],
    rules: { "no-console": "off" },
  },
  {
    // Build/dev tooling + ad-hoc scripts run outside the app — they
    // legitimately print to stdout for human operators.
    files: ["scripts/**/*.{ts,js,mjs,cjs}", "*.config.{ts,js,mjs,cjs}"],
    rules: { "no-console": "off" },
  },
  {
    // Test runners and Playwright fixtures print to stdout by design.
    files: [
      "__tests__/**/*.{ts,tsx}",
      "e2e/**/*.{ts,tsx}",
      "jest.setup.ts",
      "instrumentation.ts",
    ],
    // Tests print to stdout by design, and test fixtures poke bindings like
    // env.DB_LEDGER directly to exercise the resolver — neither is a
    // production call site, so the ledger-seam guard doesn't apply here.
    rules: { "no-console": "off", "no-restricted-syntax": "off" },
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
    "mobile/**",              // Expo app — linted via `cd mobile && npx expo lint`
    "packages/shared/**",     // Shared TS package — typechecked by its own tsc
    // Supabase Edge Functions are Deno code, not Node — checked by `deno
    // check` at deploy time. Skip in the Node ESLint pipeline.
    "supabase/functions/**",
    ".design-sync/**",        // Design-sync build tooling — not app code
  ]),
]);

export default eslintConfig;
