/**
 * Auth gate tests — redirect behaviour for unauthenticated users.
 *
 * These tests do NOT use any auth fixtures; they verify that the middleware
 * correctly blocks and redirects requests to protected zones.
 */

import { test, expect } from "@playwright/test";

test.describe("Unauthenticated access", () => {
  test("/app redirects to sign-in", async ({ page }) => {
    await page.goto("/app");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/app/transactions redirects to sign-in", async ({ page }) => {
    await page.goto("/app/transactions");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/app/settings redirects to sign-in", async ({ page }) => {
    await page.goto("/app/settings");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/coach redirects to sign-in or returns 404", async ({ page }) => {
    const response = await page.goto("/coach");
    // Middleware returns 404 for coach routes when the caller is not a coach,
    // or redirects to sign-in when not authenticated at all.
    const url = page.url();
    const status = response?.status() ?? 0;
    const isSignInRedirect = url.includes("sign-in");
    const is404 = status === 404;
    expect(isSignInRedirect || is404).toBe(true);
  });

  test("/admin returns 404 for unauthenticated visitors", async ({ page }) => {
    const response = await page.goto("/admin");
    // Admin always returns 404 — never exposes its existence via redirect.
    expect(response?.status()).toBe(404);
  });

  test("sign-in page preserves next param on redirect", async ({ page }) => {
    await page.goto("/app/transactions");
    const url = new URL(page.url());
    // next= should point back to the originally requested path
    expect(url.searchParams.get("next")).toContain("/app/transactions");
  });
});
