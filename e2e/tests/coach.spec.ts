/**
 * Coach platform tests.
 *
 * Prerequisites: global setup + seed-d1 must have run.
 * Requires Cloudflare runtime (D1/KV bindings) — skipped when targeting next dev.
 */

import { test, expect } from "../../e2e/fixtures";
import { requiresCfRuntime } from "../helpers";

test.describe("Coach platform — access", () => {
  test.beforeEach(requiresCfRuntime);

  test("coach can access /coach dashboard", async ({ coachPage }) => {
    await coachPage.goto("/coach");
    await expect(coachPage).toHaveURL(/\/coach/);
    await expect(coachPage).not.toHaveURL(/sign-in/);
  });

  test("coach dashboard shows clients table or empty/welcome state", async ({ coachPage }) => {
    await coachPage.goto("/coach");
    const hasTable = await coachPage.locator("table").count() > 0;
    const hasEmptyState = await coachPage.getByText(/no clients|get started|invite|welcome/i).count() > 0;
    expect(hasTable || hasEmptyState).toBe(true);
  });

  test("coach can access /coach/settings", async ({ coachPage }) => {
    await coachPage.goto("/coach/settings");
    await expect(coachPage).toHaveURL(/\/coach\/settings/);
    await expect(coachPage).not.toHaveURL(/sign-in/);
  });

  test("coach can access /coach/invite", async ({ coachPage }) => {
    await coachPage.goto("/coach/invite");
    await expect(coachPage).toHaveURL(/\/coach\/invite/);
  });

  test("coach can access the consumer app via bundle (/app)", async ({ coachPage }) => {
    await coachPage.goto("/app");
    // Coach subscription bundles the consumer app — should not redirect to /pricing
    await expect(coachPage).toHaveURL(/\/app/);
    await expect(coachPage).not.toHaveURL(/pricing/);
  });

  test("coach can access /coach/insights", async ({ coachPage }) => {
    await coachPage.goto("/coach/insights");
    await expect(coachPage).toHaveURL(/\/coach\/insights/);
  });
});

test.describe("Coach platform — role isolation", () => {
  test.beforeEach(requiresCfRuntime);

  test("consumer user cannot access /coach (404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach");
    expect(response?.status()).toBe(404);
  });

  test("cancelled user cannot access /coach (404)", async ({ cancelledPage }) => {
    const response = await cancelledPage.goto("/coach");
    expect(response?.status()).toBe(404);
  });

  test("consumer cannot access /coach/settings (404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach/settings");
    expect(response?.status()).toBe(404);
  });
});
