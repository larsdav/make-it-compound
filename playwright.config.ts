import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Load .env.local so SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET etc. are
// available in global-setup and tests without needing them re-exported as
// shell env vars on every run.
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env.development" }); // ENVIRONMENT=development (skips MFA)

/**
 * E2E test configuration.
 *
 * Default target: https://dev.makeitcompound.com (the deployed dev environment).
 * Override with PLAYWRIGHT_BASE_URL to point at a local preview server:
 *   PLAYWRIGHT_BASE_URL=http://localhost:8788 npx playwright test
 *
 * Local preview requirements:
 *   1. Build: `npm run build` (or `opennextjs-cloudflare build`)
 *   2. Start: `opennextjs-cloudflare preview` (port 8788)
 *   3. Set SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET
 *      to the dev project values (already in .env.local)
 *
 * First-time setup — run once to create test users in Supabase and seed D1:
 *   npx playwright test --project=setup
 *
 * Subsequent runs:
 *   npx playwright test
 */
export default defineConfig({
  testDir: "./e2e/tests",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  timeout: 30_000,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? "github" : "list",
  fullyParallel: true,

  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "https://dev.makeitcompound.com",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  outputDir: "playwright-report",
});
