/**
 * Subscription gate tests.
 *
 * Verifies that the middleware enforces the subscription check correctly for
 * different user states.  Requires the global setup to have run (auth state
 * files must exist in e2e/.auth/).
 *
 * The cancelled/no-subscription user has a valid Supabase session but NO
 * row in D1 subscriptions — middleware should redirect them to /pricing.
 * The consumer user has an active subscription and should reach /app.
 */

import { test, expect } from "../../e2e/fixtures";

test.describe("Subscription gate", () => {
  test("active consumer can access /app", async ({ consumerPage }) => {
    await consumerPage.goto("/app");
    // Should NOT be redirected to /pricing or /auth/sign-in
    await expect(consumerPage).not.toHaveURL(/pricing/);
    await expect(consumerPage).not.toHaveURL(/sign-in/);
    await expect(consumerPage).toHaveURL(/\/app/);
  });

  test("cancelled user is redirected to /pricing", async ({ cancelledPage }) => {
    await cancelledPage.goto("/app");
    await expect(cancelledPage).toHaveURL(/pricing/);
  });

  test("cancelled user cannot reach /app/transactions", async ({ cancelledPage }) => {
    await cancelledPage.goto("/app/transactions");
    await expect(cancelledPage).not.toHaveURL(/\/app\/transactions/);
    // Lands on /pricing or /auth/sign-in
    const url = cancelledPage.url();
    expect(url.includes("pricing") || url.includes("sign-in")).toBe(true);
  });

  test("cancelled user can still reach /pricing", async ({ cancelledPage }) => {
    await cancelledPage.goto("/pricing");
    // /pricing is public — should load fine
    await expect(cancelledPage).toHaveURL(/pricing/);
    await expect(cancelledPage.locator("h1").first()).toBeVisible();
  });

  test("active consumer can reach /app/settings/billing", async ({ consumerPage }) => {
    await consumerPage.goto("/app/settings/billing");
    // Always reachable regardless of subscription status (so users can fix payment)
    await expect(consumerPage).not.toHaveURL(/sign-in/);
    await expect(consumerPage).not.toHaveURL(/pricing/);
  });
});
