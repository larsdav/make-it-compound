/**
 * Coach platform tests.
 *
 * Prerequisites: global setup + seed-d1 must have run so the coach user has
 * an approved coach_profiles row and an active coach_subscriptions row in D1.
 */

import { test, expect } from "../../e2e/fixtures";

test.describe("Coach platform — access", () => {
  test("coach can access /coach dashboard", async ({ coachPage }) => {
    await coachPage.goto("/coach");
    await expect(coachPage).toHaveURL(/\/coach/);
    await expect(coachPage).not.toHaveURL(/sign-in/);
    await expect(coachPage).not.toHaveURL(/404/);
  });

  test("coach dashboard shows clients table or empty state", async ({ coachPage }) => {
    await coachPage.goto("/coach");
    // Either a table or a welcome card / empty state should be visible
    const hasTable = await coachPage.locator("table").count() > 0;
    const hasEmptyState = await coachPage.getByText(/no clients|get started|invite/i).count() > 0;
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

  test("coach can also access the consumer app (/app)", async ({ coachPage }) => {
    await coachPage.goto("/app");
    // Coach subscription bundles the consumer app
    await expect(coachPage).toHaveURL(/\/app/);
    await expect(coachPage).not.toHaveURL(/pricing/);
  });
});

test.describe("Coach platform — access boundaries", () => {
  test("consumer cannot access /coach (returns 404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach");
    expect(response?.status()).toBe(404);
  });

  test("cancelled user cannot access /coach (returns 404)", async ({ cancelledPage }) => {
    const response = await cancelledPage.goto("/coach");
    // Not a coach role → 404
    expect(response?.status()).toBe(404);
  });
});
