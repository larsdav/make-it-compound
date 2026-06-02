/**
 * Shared constants for the Playwright E2E suite.
 *
 * TEST_USERS defines the three personas used across all tests.
 * Their D1 rows are seeded by e2e/seed-d1.ts; their Supabase auth
 * accounts are created by the global setup.
 */

import path from "path";

export const AUTH_DIR = path.join(__dirname, ".auth");

export const TEST_USERS = {
  /**
   * A regular consumer with an active monthly subscription.
   * Can access /app/*. Cannot access /coach/*.
   */
  consumer: {
    email: "e2e-consumer@playwright.mic.test",
    password: "PlaywrightTest1!",
    storageState: path.join(__dirname, ".auth", "consumer.json"),
  },

  /**
   * An approved coach with an active coach subscription.
   * Can access /app/* (bundled) and /coach/*.
   */
  coach: {
    email: "e2e-coach@playwright.mic.test",
    password: "PlaywrightTest1!",
    storageState: path.join(__dirname, ".auth", "coach.json"),
  },

  /**
   * A user whose consumer subscription is cancelled.
   * Gets redirected to /pricing when accessing /app/*.
   * No D1 subscription row needed — absence of a row is equivalent.
   */
  cancelled: {
    email: "e2e-cancelled@playwright.mic.test",
    password: "PlaywrightTest1!",
    storageState: path.join(__dirname, ".auth", "cancelled.json"),
  },
} as const;

export type UserRole = keyof typeof TEST_USERS;
