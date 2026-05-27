/**
 * Authenticated consumer app tests.
 *
 * Prerequisites: global setup + seed-d1 must have run.
 * Requires Cloudflare runtime (D1/KV bindings) — skipped when targeting next dev.
 */

import { test, expect } from "../../e2e/fixtures";
import { requiresCfRuntime } from "../helpers";

test.describe("Consumer app — navigation", () => {
  test.beforeEach(requiresCfRuntime);

  test("dashboard loads with sidebar nav", async ({ consumerPage }) => {
    await consumerPage.goto("/app");
    await expect(consumerPage).toHaveURL(/\/app/);
    await expect(consumerPage.locator("nav")).toBeVisible();
  });

  test("/app/transactions loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/transactions");
    await expect(consumerPage).toHaveURL(/\/app\/transactions/);
    await expect(consumerPage.locator("h1, h2").first()).toBeVisible();
  });

  test("/app/accounts loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/accounts");
    await expect(consumerPage).toHaveURL(/\/app\/accounts/);
  });

  test("/app/budget loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/budget");
    await expect(consumerPage).toHaveURL(/\/app\/budget/);
  });

  test("/app/analytics loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/analytics");
    await expect(consumerPage).toHaveURL(/\/app\/analytics/);
  });

  test("/app/forecast loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/forecast");
    await expect(consumerPage).toHaveURL(/\/app\/forecast/);
  });

  test("/app/settings loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/settings");
    await expect(consumerPage).toHaveURL(/\/app\/settings/);
  });

  test("/app/settings/coach loads the connect-a-coach form", async ({ consumerPage }) => {
    await consumerPage.goto("/app/settings/coach");
    await expect(consumerPage).toHaveURL(/\/app\/settings\/coach/);
    await expect(consumerPage.locator("form, input").first()).toBeVisible();
  });

  test("/app/goals loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/goals");
    await expect(consumerPage).toHaveURL(/\/app\/goals/);
  });
});

test.describe("Consumer app — access boundaries", () => {
  test.beforeEach(requiresCfRuntime);

  test("consumer cannot access /coach (returns 404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach");
    expect(response?.status()).toBe(404);
  });

  test("consumer cannot access /admin (returns 404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/admin");
    expect(response?.status()).toBe(404);
  });

  test("consumer cannot access /coach/settings (returns 404)", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach/settings");
    expect(response?.status()).toBe(404);
  });
});
