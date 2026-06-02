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
  coverageThreshold: {
    global: {
      lines: 80,
      branches: 70,
      functions: 80,
      statements: 80,
    },
  },
  testMatch: ["**/__tests__/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
  // apps/mobile is a separate Expo/React-Native package with its own
  // jest-expo preset. Its tests are run via `cd apps/mobile && npm test`.
  testPathIgnorePatterns: ["/node_modules/", "/e2e/", "/apps/mobile/"],
  transform: {},
};

export default createJestConfig(config);
