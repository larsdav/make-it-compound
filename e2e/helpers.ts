/**
 * Shared test helpers for the E2E suite.
 */

import { test } from "@playwright/test";

/**
 * Returns true when Playwright is targeting a Cloudflare Workers runtime
 * (local preview on port 8788, or a deployed CF env).
 *
 * Tests that need D1 / KV bindings should call:
 *   test.skip(!cfRuntime, "Requires CF runtime — run with PLAYWRIGHT_BASE_URL=http://localhost:8788");
 */
export const cfRuntime = (() => {
  const base = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
  return !base.includes("localhost:3000");
})();

/**
 * Skip a test when the CF runtime is not available.
 * Wraps test.skip with a standard message so skips are discoverable.
 */
export function requiresCfRuntime() {
  test.skip(
    !cfRuntime,
    "Requires Cloudflare runtime (D1/KV bindings). " +
    "Run: opennextjs-cloudflare preview, then " +
    "PLAYWRIGHT_BASE_URL=http://localhost:8788 npx playwright test"
  );
}
