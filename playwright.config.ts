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
 *
 * Projects:
 *   chromium        — full suite (default)
 *   visual          — visual regression only (npx playwright test --project=visual)
 *   performance     — perf timing only      (npx playwright test --project=performance)
 *
 * Snapshot update:
 *   npm run e2e:update-snapshots
 *   npx playwright test --project=visual --update-snapshots
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3000";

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

  // Visual regression snapshot configuration.
  // Snapshots live alongside the spec in e2e/tests/__snapshots__/ and are
  // committed to the repo.  The threshold is the maximum ratio of pixels
  // allowed to differ — 0.01 = 1%.  We prefer maxDiffPixels per-test
  // (set in each toHaveScreenshot() call) over a global ratio because
  // different pages have different amounts of dynamic content.
  expect: {
    toHaveScreenshot: {
      // Fail if > 0.1% of pixels differ beyond the per-test maxDiffPixels.
      // This global ratio is the last line of defence; per-test budgets
      // are set more precisely in visual.spec.ts.
      maxDiffPixelRatio: 0.001,
      // Scale factor normalises Retina displays so 1 CSS pixel = 1 snapshot
      // pixel regardless of where the test runs.
      scale: "css",
      // Snapshots dir: e2e/tests/__snapshots__/
      // (Playwright default: alongside the spec file)
    },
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
    // ── Default project — full E2E suite ───────────────────────────────────
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // Exclude visual and perf specs from the default run so `npx playwright
      // test` doesn't need baselines to exist and doesn't add perf noise.
      testIgnore: ["**/visual.spec.ts", "**/performance.spec.ts"],
    },

    // ── Visual regression project ──────────────────────────────────────────
    // Run with: npx playwright test --project=visual
    // Update:   npx playwright test --project=visual --update-snapshots
    //           (or: npm run e2e:update-snapshots)
    //
    // Uses a fixed viewport and disables animations globally so screenshots
    // are deterministic.  Per-test masks handle dynamic content (amounts,
    // timestamps) — see visual.spec.ts.
    {
      name: "visual",
      use: {
        ...devices["Desktop Chrome"],
        // Deterministic font rendering across OS / CI.
        launchOptions: {
          args: [
            "--font-render-hinting=none",
            "--disable-lcd-text",
            "--force-device-scale-factor=1",
          ],
        },
      },
      testMatch: ["**/visual.spec.ts"],
    },

    // ── Performance project ────────────────────────────────────────────────
    // Run with: npx playwright test --project=performance
    //           (or: npm run e2e:perf)
    //
    // Single worker, no retries — performance numbers are meaningful only
    // when the browser is not competing with parallel tests.
    {
      name: "performance",
      use: {
        ...devices["Desktop Chrome"],
        // Disable service workers so cached responses don't skew TTFB.
        serviceWorkers: "block",
      },
      testMatch: ["**/performance.spec.ts"],
    },
  ],

  outputDir: "playwright-report",
});
