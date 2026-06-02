import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Load .env.local so SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET etc. are
// available in global-setup and tests without needing them re-exported as
// shell env vars on every run.
loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env.development", quiet: true }); // ENVIRONMENT=development (skips MFA)

/**
 * E2E test configuration.
 *
 * Default target: http://localhost:3000 (next dev, auto-started).
 * The `next dev` server is sufficient for:
 *   - Public marketing page tests
 *   - Auth-gate / redirect tests (middleware runs before any D1 access
 *     for unauthenticated requests)
 *
 * For tests that exercise subscription gating, the dashboard, or the coach
 * platform (all of which need the D1 / KV Cloudflare bindings), you must
 * point at a CF-runtime server:
 *
 *   # Build once, then start preview (port 8788):
 *   npm run build && opennextjs-cloudflare preview
 *
 *   # Then run with:
 *   PLAYWRIGHT_BASE_URL=http://localhost:8788 npx playwright test
 *   # or against the deployed dev worker:
 *   PLAYWRIGHT_BASE_URL=https://dev.makeitcompound.com npx playwright test
 *   # (note: dev.makeitcompound.com is behind Cloudflare Access —
 *   #  use a CF Access service-token header or test against local preview)
 *
 * Teardown behaviour:
 *   By default teardown only runs in CI to avoid re-creating test users on
 *   every local run.  Force teardown with PLAYWRIGHT_FORCE_TEARDOWN=1.
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";

// Tests that need D1/KV bindings skip themselves when the target is next dev.
// Export so test files can import and call test.skip(needsCfRuntime(…), …).
export const CF_RUNTIME = !BASE_URL.includes("localhost:3000");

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
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },

  // Auto-start next dev when targeting localhost:3000. Reuse an already-running
  // server in dev so you can keep `npm run dev` open and iterate quickly.
  webServer: CF_RUNTIME
    ? undefined
    : {
        command: "npm run dev",
        url: "http://localhost:3000",
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        stdout: "ignore",
        stderr: "pipe",
      },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  outputDir: "playwright-report",
});
