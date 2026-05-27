/**
 * Authenticated app behavior — requires CF runtime (D1 + real session).
 *
 * These tests use pre-built auth fixtures from global-setup.  They exercise
 * the cases that unit tests and unauthenticated E2E tests can't reach:
 *
 *   • Active consumer can load the Compound dashboard
 *   • Subscription gate redirects a cancelled user to /app/settings/billing
 *   • Role guard: an authenticated consumer hitting /coach gets 404 (not a
 *     redirect to sign-in, which would merely confirm the route exists)
 *   • Role guard: an authenticated consumer hitting /admin gets 404
 *   • The onboarding gate lets a consumer reach /app/onboarding
 *
 * Skip guards: all tests call requiresCfRuntime() because they need D1 for
 * session verification and subscription/profile reads.
 */

import { test, expect } from "@playwright/test";
import { requiresCfRuntime } from "../helpers";
import { TEST_USERS } from "../config";

// ── Consumer (active subscription) ───────────────────────────────────────────

test.describe("Active consumer — app access", () => {
  test.use({ storageState: TEST_USERS.consumer.storageState });

  test("can reach /app without a redirect", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app");
    expect(res?.status()).toBe(200);
    await expect(page).not.toHaveURL(/sign-in|pricing|billing/);
  });

  test("/app renders the main app UI (sidebar or dashboard content)", async ({ page }) => {
    requiresCfRuntime(test);
    await page.goto("/app");
    // Either the empty-state welcome or the loaded dashboard — both have a heading
    await expect(page.locator("h1, h2, nav").first()).toBeVisible();
  });

  test("/app/transactions loads without a 500", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/transactions");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/app/budget loads without a 500", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/budget");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/app/goals loads without a 500", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/goals");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/app/accounts loads without a 500", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/accounts");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/app/settings loads without a 500", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/settings");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });
});

// ── Role guard: consumer cannot access coach or admin zones ──────────────────
// The real security invariant: authenticated wrong-role users get 404, not a
// redirect to sign-in (which would reveal the route exists via enumeration).

test.describe("Consumer — role boundary (404 guard)", () => {
  test.use({ storageState: TEST_USERS.consumer.storageState });

  test("/coach returns 404 for an authenticated consumer (not sign-in redirect)", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/coach");
    expect(res?.status()).toBe(404);
    // Must not redirect to sign-in — that would reveal the route exists
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/coach/settings returns 404 for an authenticated consumer", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/coach/settings");
    expect(res?.status()).toBe(404);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/coach/invite returns 404 for an authenticated consumer", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/coach/invite");
    expect(res?.status()).toBe(404);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/admin returns 404 for an authenticated consumer", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/admin");
    expect(res?.status()).toBe(404);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/admin/users returns 404 for an authenticated consumer", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/admin/users");
    expect(res?.status()).toBe(404);
    await expect(page).not.toHaveURL(/sign-in/);
  });
});

// ── Cancelled subscription gate ───────────────────────────────────────────────
// A user whose subscription is cancelled must be blocked from /app and sent
// to /app/settings/billing (the reactivation card), not /pricing.

test.describe("Cancelled user — subscription gate", () => {
  test.use({ storageState: TEST_USERS.cancelled.storageState });

  test("/app redirects to /app/settings/billing (not /pricing)", async ({ page }) => {
    requiresCfRuntime(test);
    await page.goto("/app");
    await expect(page).toHaveURL(/app\/settings\/billing/);
  });

  test("/app/transactions also redirects to /app/settings/billing", async ({ page }) => {
    requiresCfRuntime(test);
    await page.goto("/app/transactions");
    await expect(page).toHaveURL(/app\/settings\/billing/);
  });

  test("/app/settings/billing is reachable for a cancelled user (always-allowed path)", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/settings/billing");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(/app\/settings\/billing/);
  });

  test("/app/onboarding is reachable for a cancelled user (always-allowed path)", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app/onboarding");
    // Must be reachable — gateForApp explicitly allows onboarding for recovery
    expect(res?.status()).toBe(200);
    await expect(page).not.toHaveURL(/sign-in/);
  });
});

// ── Coach account ─────────────────────────────────────────────────────────────

test.describe("Coach — platform access", () => {
  test.use({ storageState: TEST_USERS.coach.storageState });

  test("can reach /coach dashboard", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/coach");
    expect(res?.status()).toBe(200);
    await expect(page).not.toHaveURL(/sign-in|pricing/);
  });

  test("can reach /coach/settings", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/coach/settings");
    expect(res?.status()).toBe(200);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("coach can also access the consumer app (/app is bundled)", async ({ page }) => {
    requiresCfRuntime(test);
    const res = await page.goto("/app");
    expect(res?.status()).toBe(200);
    await expect(page).not.toHaveURL(/sign-in|pricing|billing/);
  });
});
