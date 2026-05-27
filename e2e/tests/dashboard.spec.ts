/**
 * Authenticated consumer app tests.
 *
 * Prerequisites: global setup + seed-d1 must have run so the consumer user
 * has an active subscription and a completed onboarding record in D1.
 */

import { test, expect } from "../../e2e/fixtures";

test.describe("Consumer app — navigation", () => {
  test("dashboard loads and shows nav", async ({ consumerPage }) => {
    await consumerPage.goto("/app");
    await expect(consumerPage).toHaveURL(/\/app/);
    // Sidebar / nav should be present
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

  test("/app/settings loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/settings");
    await expect(consumerPage).toHaveURL(/\/app\/settings/);
  });

  test("/app/settings/coach loads", async ({ consumerPage }) => {
    await consumerPage.goto("/app/settings/coach");
    await expect(consumerPage).toHaveURL(/\/app\/settings\/coach/);
    // Should contain a coach-connect form / code input
    await expect(consumerPage.locator("form, input").first()).toBeVisible();
  });
});

test.describe("Consumer app — access boundaries", () => {
  test("consumer cannot access /coach dashboard", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/coach");
    // Consumer role → middleware returns 404 (same as unauthenticated)
    expect(response?.status()).toBe(404);
  });

  test("consumer cannot access /admin", async ({ consumerPage }) => {
    const response = await consumerPage.goto("/admin");
    expect(response?.status()).toBe(404);
  });
});
