/**
 * Subscription gate tests.
 *
 * Verifies the middleware subscription check for different user states.
 * Requires Cloudflare runtime (D1 bindings) — skipped when targeting next dev.
 */

import { test, expect } from "../../e2e/fixtures";
import { requiresCfRuntime } from "../helpers";

test.describe("Subscription gate — active consumer", () => {
  test.beforeEach(requiresCfRuntime);

  test("active consumer can access /app", async ({ consumerPage }) => {
    await consumerPage.goto("/app");
    await expect(consumerPage).not.toHaveURL(/pricing/);
    await expect(consumerPage).not.toHaveURL(/sign-in/);
    await expect(consumerPage).toHaveURL(/\/app/);
  });

  test("active consumer can access /app/transactions", async ({ consumerPage }) => {
    await consumerPage.goto("/app/transactions");
    await expect(consumerPage).toHaveURL(/\/app\/transactions/);
  });

  test("active consumer can reach /app/settings/billing", async ({ consumerPage }) => {
    // Always reachable regardless of subscription status
    await consumerPage.goto("/app/settings/billing");
    await expect(consumerPage).not.toHaveURL(/sign-in/);
    await expect(consumerPage).not.toHaveURL(/pricing/);
  });
});

test.describe("Subscription gate — cancelled/missing subscription", () => {
  test.beforeEach(requiresCfRuntime);

  test("cancelled user is redirected to /pricing when accessing /app", async ({ cancelledPage }) => {
    await cancelledPage.goto("/app");
    await expect(cancelledPage).toHaveURL(/pricing/);
  });

  test("cancelled user cannot reach /app/transactions", async ({ cancelledPage }) => {
    await cancelledPage.goto("/app/transactions");
    const url = cancelledPage.url();
    expect(url.includes("pricing") || url.includes("sign-in")).toBe(true);
  });

  test("cancelled user can still visit /pricing", async ({ cancelledPage }) => {
    await cancelledPage.goto("/pricing");
    await expect(cancelledPage).toHaveURL(/pricing/);
    await expect(cancelledPage.locator("h1").first()).toBeVisible();
  });

  test("cancelled user can access /app/onboarding (always allowed)", async ({ cancelledPage }) => {
    await cancelledPage.goto("/app/onboarding");
    // /app/onboarding bypasses the subscription gate so users can re-subscribe
    await expect(cancelledPage).not.toHaveURL(/pricing/);
  });
});
