/**
 * Pricing accuracy tests.
 *
 * Coach prices appear on three separate pages (home, /pricing, /for-coaches).
 * These tests pin the exact dollar amounts so a copy-edit divergence from the
 * Paddle price IDs is caught before it reaches production.
 *
 * Source of truth for amounts:
 *   - Coach tiers:     $79 (Starter), $159 (Growth), $299 (Pro)  — from lib/coach/plans.ts
 *   - Individual Base: $9.99/mo, $99/yr   — from pricing-constants.ts
 *   - Individual Plus: $16.99/mo, $169/yr — from pricing-constants.ts
 *
 * All tests run against next dev (no CF bindings needed).
 */

import { test, expect } from "@playwright/test";

// ── Home page pricing section ─────────────────────────────────────────────────

test.describe("Home page — pricing section (#pricing)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/#pricing");
  });

  test("shows the Starter coach tier at $79", async ({ page }) => {
    const section = page.locator("#pricing");
    await expect(section.getByText(/\$79/)).toBeVisible();
  });

  test("shows the Growth coach tier at $159", async ({ page }) => {
    const section = page.locator("#pricing");
    await expect(section.getByText(/\$159/).first()).toBeVisible();
  });

  test("shows the Pro coach tier at $299", async ({ page }) => {
    const section = page.locator("#pricing");
    await expect(section.getByText(/\$299/)).toBeVisible();
  });

  test("shows Starter, Growth, and Pro tier names", async ({ page }) => {
    const section = page.locator("#pricing");
    await expect(section.getByText(/starter/i).first()).toBeVisible();
    await expect(section.getByText(/growth/i).first()).toBeVisible();
    await expect(section.getByText(/pro/i).first()).toBeVisible();
  });

  test("all coach CTA buttons link to /coaches/apply", async ({ page }) => {
    const section = page.locator("#pricing");
    const coachLinks = section.getByRole("link", { name: /sign up as a coach|apply/i });
    const count = await coachLinks.count();
    expect(count).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < count; i++) {
      const href = await coachLinks.nth(i).getAttribute("href");
      expect(href).toMatch(/coaches\/apply/);
    }
  });

  test("shows individual plan at $9.99", async ({ page }) => {
    const section = page.locator("#pricing");
    await expect(section.getByText(/\$9\.99/).first()).toBeVisible();
  });
});

// ── /pricing page ─────────────────────────────────────────────────────────────

test.describe("/pricing page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pricing");
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });

  test("shows all three coach tier prices: $79, $159, $299", async ({ page }) => {
    await expect(page.getByText(/\$79/)).toBeVisible();
    await expect(page.getByText(/\$159/).first()).toBeVisible();
    await expect(page.getByText(/\$299/)).toBeVisible();
  });

  test("Growth tier is marked as most popular", async ({ page }) => {
    await expect(page.getByText(/most popular/i)).toBeVisible();
  });

  test("individual Base plan shows $9.99/month", async ({ page }) => {
    await expect(page.getByText(/\$9\.99/).first()).toBeVisible();
  });

  test("individual Plus plan shows $16.99/month", async ({ page }) => {
    await expect(page.getByText(/\$16\.99/).first()).toBeVisible();
  });

  test("coach CTA links point to /coaches/apply", async ({ page }) => {
    const coachLinks = page.getByRole("link", { name: /sign up as a coach/i });
    await expect(coachLinks.first()).toBeVisible();
    const href = await coachLinks.first().getAttribute("href");
    expect(href).toMatch(/coaches\/apply/);
  });

  test("individual signup CTA links to /signup", async ({ page }) => {
    const signupLinks = page.getByRole("link", { name: /start free trial|try it free/i });
    await expect(signupLinks.first()).toBeVisible();
    const href = await signupLinks.first().getAttribute("href");
    expect(href).toMatch(/signup/);
  });

  test("does not show pricing in a 500 or error state", async ({ page }) => {
    await expect(page.getByText(/something went wrong|error/i)).not.toBeVisible();
  });
});

// ── /for-coaches pricing section ──────────────────────────────────────────────

test.describe("/for-coaches page — pricing section", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/for-coaches#pricing");
  });

  test("shows all three coach tier prices", async ({ page }) => {
    await expect(page.getByText(/\$79/).first()).toBeVisible();
    await expect(page.getByText(/\$159/).first()).toBeVisible();
    await expect(page.getByText(/\$299/).first()).toBeVisible();
  });

  test("coach CTA links to /coaches/apply", async ({ page }) => {
    const link = page.getByRole("link", { name: /sign up as a coach|apply/i }).first();
    await expect(link).toBeVisible();
    const href = await link.getAttribute("href");
    expect(href).toMatch(/coaches\/apply/);
  });
});

// ── Price consistency check ───────────────────────────────────────────────────
// All three coach-price surfaces should show the same values. If one page
// drifts, this test catches it without needing to update multiple places.

test.describe("Coach price consistency across pages", () => {
  const pages = [
    { name: "home #pricing", url: "/#pricing" },
    { name: "/pricing",      url: "/pricing" },
    { name: "/for-coaches",  url: "/for-coaches" },
  ] as const;

  for (const { name, url } of pages) {
    test(`${name} shows $79, $159, and $299`, async ({ page }) => {
      await page.goto(url);
      await expect(page.getByText(/\$79/).first()).toBeVisible();
      await expect(page.getByText(/\$159/).first()).toBeVisible();
      await expect(page.getByText(/\$299/).first()).toBeVisible();
    });
  }
});
