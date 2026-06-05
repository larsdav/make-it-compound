import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "jest-environment-jsdom",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
  },
  collectCoverageFrom: [
    "app/**/*.{ts,tsx}",
    "lib/**/*.{ts,tsx}",
    "components/**/*.{ts,tsx}",
    "middleware.ts",
    "!app/studio/**",
    "!app/**/layout.tsx",
    "!app/globals.css",
    "!**/*.d.ts",
    "!**/node_modules/**",
  ],
  // Thresholds are set to the measured baseline (2026-06-05: ~29% lines/statements,
  // ~69% branches, ~41% functions) so CI fails only on regression, not on the
  // existing gap. Raise these incrementally as coverage improves — never lower them.
  // Thresholds are set to the measured baseline (2026-06-05: ~29% lines/statements,
  // ~69% branches, ~41% functions) so CI fails only on regression, not on the
  // existing gap. Raise these incrementally as coverage improves — never lower them.
  coverageThreshold: {
    global: {
      lines:      29,
      branches:   65,
      functions:  41,
      statements: 29,
    },
  },
  testMatch: ["**/__tests__/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
  // apps/mobile is a separate Expo/React-Native package with its own
  // jest-expo preset. Its tests are run via `cd apps/mobile && npm test`.
  // .claude/worktrees holds scratch agent git worktrees — full repo copies whose
  // duplicate test files + manual mocks (e.g. cfEnvMock) otherwise collide in
  // jest's haste map and make module resolution (e.g. db.withSession) nondeterministic.
  testPathIgnorePatterns: ["/node_modules/", "/e2e/", "/apps/mobile/", "/\\.claude/"],
  modulePathIgnorePatterns: ["/\\.claude/"],
  transform: {},
};

export default createJestConfig(config);
