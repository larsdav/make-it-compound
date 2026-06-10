/**
 * Vitest config for the mobile package's unit tests (`mobile/__tests__/`).
 *
 * These tests cover pure logic only (shared utils, stores, API error
 * handling, push routing) in a node environment — React Native / Expo
 * native modules are vi.mock'd per test file, never loaded. Component
 * tests (React Native Testing Library) are a post-launch item; see
 * mobile/docs/testing.md. The web repo's suite stays on jest at the root.
 */

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["__tests__/**/*.test.ts"],
    environment: "node",
  },
});
