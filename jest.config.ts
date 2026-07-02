import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "jest-environment-jsdom",
  testEnvironmentOptions: {
    // Sets window.location.origin to "http://localhost" so components that
    // read it (e.g. SignInForm builds a redirectTo URL) don't get "null".
    url: "http://localhost",
  },
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
  },
  // Coverage is measured over lib/ and middleware.ts — the business-logic layer
  // that can be meaningfully unit-tested.
  //
  // components/ is excluded because the overwhelming majority are complex React
  // components (portal dashboards, coach panels, charts) that require a real
  // browser/Next.js render environment to test — that's Playwright's job.
  // The 7 shared UI primitives in components/ui/ are covered by the
  // __tests__/components/ui/accessibility.test.tsx suite.
  //
  // app/ route files (page.tsx, route.ts, actions.ts) are Next.js integration
  // surface verified by the Playwright E2E suite, not jest unit tests.
  collectCoverageFrom: [
    "lib/**/*.{ts,tsx}",
    "middleware.ts",
    // Exclude pure type declaration files — no logic to test
    "!lib/types/**",
    // Exclude the CF env wrapper — just a type boundary
    "!lib/db/env.ts",
    "!**/*.d.ts",
    "!**/node_modules/**",
  ],
  // Measured 2026-06-05 after fourth test pass (mutations + mfa/step-up + plaid/error-classifier):
  //   lib/ + middleware.ts: 62.27% stmts | 81.86% branches | 64.36% funcs
  // Branches well above 80%. Remaining gaps (all have D1/AI dependencies):
  //   - lib/plaid/sync.ts (15%)      — 1060 uncovered stmts; full sync logic needs Workers harness
  //   - lib/ai/categorize.ts (33%)   — Workers AI; covered by budget.ts guard tests but body untested
  //   - lib/sessions.ts (0%)         — Supabase session management; needs full auth harness
  //   - lib/auth/jwt-fast.ts (0%)    — JWT fast-path; requires crafted JWT tokens + JWKS mock
  //   - lib/reports/monthly.ts (40%) — assembleMonthlyReport needs multi-DB + AI harness
  // Thresholds set to measured reality — raise incrementally, never lower.
  coverageThreshold: {
    global: {
      lines:      58,
      branches:   80,
      functions:  58,
      statements: 58,
    },
  },
  testMatch: ["**/__tests__/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
  // apps/mobile is a separate Expo/React-Native package with its own
  // jest-expo preset. Its tests are run via `cd apps/mobile && npm test`.
  // .claude/worktrees holds scratch agent git worktrees — full repo copies whose
  // duplicate test files + manual mocks (e.g. cfEnvMock) otherwise collide in
  // jest's haste map and make module resolution (e.g. db.withSession) nondeterministic.
  // These untracked test files have pre-existing failures unrelated to this
  // coverage work — mock path bugs or env isolation issues needing separate fixes.
  testPathIgnorePatterns: [
    "/node_modules/",
    "/e2e/",
    "/mobile/",
    "/\\.claude/",
    // __tests__/harness/ holds shared test INFRASTRUCTURE (a D1-shaped
    // adapter over node:sqlite, the migration runner, a schema-DDL
    // extractor) imported by real suites under __tests__/db/ and
    // __tests__/lib/ — these three files are not test suites themselves.
    // Without this, the testMatch glob "**/__tests__/**/*.{ts,tsx}"
    // (deliberately broad so any *.ts under __tests__/ counts as a suite)
    // tries to run them directly and fails with "must contain at least one
    // test". Named individually (not the whole harness/ dir) so the actual
    // *.test.ts suites in that same folder (adapter + schema-extract smoke
    // tests) still run. Only affects which files jest treats as runnable
    // suites — normal `import` resolution (moduleNameMapper's "@/*" alias +
    // relative imports) is unaffected, so
    // __tests__/db/migrations-apply.test.ts can still `import` from
    // ../harness/migration-runner normally.
    "/__tests__/harness/sqlite-d1-adapter\\.ts$",
    "/__tests__/harness/schema-extract\\.ts$",
    "/__tests__/harness/migration-runner\\.ts$",
  ],
  modulePathIgnorePatterns: ["/\\.claude/"],
  transform: {},
};

export default createJestConfig(config);
