/**
 * Public page smoke tests — no auth required.
 *
 * Checks that marketing pages load without throwing and contain the key
 * copy / headings that define the page's purpose.  These run against
 * next dev (no CF bindings needed).
 */

import { test, expect } from "@playwright/test";

test.describe("Home page", () => {
  test("loads with coach-first headline", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Compound.*coaches|coaches.*Compound/i);
    await expect(page.locator("h1")).toContainText(
      "Your clients' real numbers — live, in one dashboard."
    );
  });

  test("has a primary CTA linking to /coaches/apply", async ({ page }) => {
    await page.goto("/");
    const applyLinks = page.getByRole("link", { name: /apply|sign up as a coach/i });
    await expect(applyLinks.first()).toBeVisible();
    const href = await applyLinks.first().getAttribute("href");
    expect(href).toMatch(/coaches\/apply/);
  });

  test("pricing section is visible on the page", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: /pricing/i }).first().click();
    // Either scrolled in-page to #pricing or navigated to /pricing
    const url = page.url();
    const hasPricingInPage =
      (await page.getByText(/\$79|Starter/i).count()) > 0;
    expect(url.includes("pricing") || hasPricingInPage).toBe(true);
  });
});

test.describe("Marketing pages", () => {
  test("/pricing loads and shows all three coach tiers", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.getByText(/Starter/i).first()).toBeVisible();
    await expect(page.getByText(/Growth/i).first()).toBeVisible();
    await expect(page.getByText(/Pro/i).first()).toBeVisible();
    // Individual plan is the secondary option — assert the live price is shown
    // (the old `/$12|individual/` regex passed on the word "individual", so the
    // price assertion was silently dead after the 2026-06-24 repricing).
    await expect(page.getByText(/\$9\.99/).first()).toBeVisible();
  });

  test("/about loads with an h1", async ({ page }) => {
    await page.goto("/about");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("/for-coaches loads with an h1", async ({ page }) => {
    await page.goto("/for-coaches");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("/coaches/apply shows the application form", async ({ page }) => {
    await page.goto("/coaches/apply");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("form")).toBeVisible();
    // Email field is present
    await expect(page.locator("input[type=email]")).toBeVisible();
  });

  test("/contact loads", async ({ page }) => {
    await page.goto("/contact");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });
});

test.describe("Auth pages", () => {
  // The sign-in form lives at /login. /auth/sign-in redirects there.
  test("/login shows the magic-link form", async ({ page }) => {
    await page.goto("/login");
    await expect(page).toHaveURL(/login/);
    await expect(page.locator("input[type=email]")).toBeVisible();
    // Submit button
    await expect(page.getByRole("button", { name: /send|sign in|magic/i })).toBeVisible();
  });

  test("/auth/sign-in redirects to /login", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page).toHaveURL(/login/);
    await expect(page.locator("input[type=email]")).toBeVisible();
  });
});

test.describe("Error pages", () => {
  test("404 page renders for an unknown route", async ({ page }) => {
    const response = await page.goto("/this-route-definitely-does-not-exist-xyz");
    expect(response?.status()).toBe(404);
    // The not-found.tsx shows "404" as large text
    await expect(page.getByText("404")).toBeVisible();
    await expect(page.getByText(/page.*hasn.*t compounded|not found/i)).toBeVisible();
  });

  test("404 page has a link back to home", async ({ page }) => {
    await page.goto("/nonexistent-page-abc123");
    await expect(page.getByRole("link", { name: /home|back/i }).first()).toBeVisible();
  });
});
