/**
 * Public page smoke tests — no auth required.
 *
 * Checks that marketing pages render without throwing and contain the key
 * headings that define the page's purpose.  These tests run against the
 * deployed dev environment and are intentionally lightweight (no visual
 * regression, no interaction) so they stay fast and stable.
 */

import { test, expect } from "@playwright/test";

test.describe("Marketing pages", () => {
  test("home page loads and has coach-first headline", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Make It Compound/i);
    // Hero heading is the first H1 on the coach-first home page
    const h1 = page.locator("h1").first();
    await expect(h1).toBeVisible();
  });

  test("/pricing loads and shows coach tiers", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page).not.toHaveURL(/sign-in/);
    // Starter / Growth / Pro tier names should appear
    await expect(page.getByText(/Starter/i).first()).toBeVisible();
    await expect(page.getByText(/Growth/i).first()).toBeVisible();
    await expect(page.getByText(/Pro/i).first()).toBeVisible();
  });

  test("/about loads", async ({ page }) => {
    await page.goto("/about");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("/for-coaches loads", async ({ page }) => {
    await page.goto("/for-coaches");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("/coaches/apply loads the application form", async ({ page }) => {
    await page.goto("/coaches/apply");
    await expect(page).not.toHaveURL(/sign-in/);
    // The form should have at minimum a submit button
    await expect(page.locator("form")).toBeVisible();
  });

  test("/auth/sign-in loads the login page", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page).toHaveURL(/sign-in/);
    // Email input field
    await expect(page.locator("input[type=email]")).toBeVisible();
  });

  test("404 page renders for unknown route", async ({ page }) => {
    const response = await page.goto("/this-route-definitely-does-not-exist");
    expect(response?.status()).toBe(404);
  });
});
