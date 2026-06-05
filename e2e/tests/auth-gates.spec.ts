/**
 * Auth gate tests — redirect behaviour for unauthenticated users.
 *
 * These tests do NOT use any auth fixtures; they verify that the middleware
 * correctly blocks and redirects requests to protected zones.  All tests run
 * against next dev (no CF bindings needed — middleware redirects unauthenticated
 * requests before any D1 access occurs).
 *
 * Middleware gate rules (from middleware.ts):
 *   /app/*   — redirect to /login (sign-in flow; route existence is public)
 *   /coach/* — 404 (non-enumerable; hides route existence from anonymous callers)
 *   /admin/* — 404 (non-enumerable; same reason)
 *
 * The sign-in form lives at /login (not /auth/sign-in which redirects there).
 */

import { test, expect } from "@playwright/test";

test.describe("Unauthenticated /app/* access", () => {
  test("/app redirects to sign-in", async ({ page }) => {
    await page.goto("/app");
    await expect(page).toHaveURL(/login/);
  });

  test("/app/transactions redirects to sign-in", async ({ page }) => {
    await page.goto("/app/transactions");
    await expect(page).toHaveURL(/login/);
  });

  test("/app/settings redirects to sign-in", async ({ page }) => {
    await page.goto("/app/settings");
    await expect(page).toHaveURL(/login/);
  });

  test("/app/budget redirects to sign-in", async ({ page }) => {
    await page.goto("/app/budget");
    await expect(page).toHaveURL(/login/);
  });

  test("/app/accounts redirects to sign-in", async ({ page }) => {
    await page.goto("/app/accounts");
    await expect(page).toHaveURL(/login/);
  });

  test("redirect preserves the next= param for /app/transactions", async ({ page }) => {
    await page.goto("/app/transactions");
    const url = new URL(page.url());
    expect(url.searchParams.get("next")).toContain("/app/transactions");
  });

  test("redirect preserves the next= param for deep paths", async ({ page }) => {
    await page.goto("/app/settings/billing");
    const url = new URL(page.url());
    expect(url.searchParams.get("next")).toContain("/app/settings/billing");
  });
});

test.describe("Unauthenticated /coach/* access — 404 (non-enumerable)", () => {
  // Middleware returns 404 for unauthenticated /coach/* requests so anonymous
  // callers cannot confirm these routes exist (same behaviour as authenticated
  // users with the wrong role). This is intentional security design.
  const COACH_ROUTES = ["/coach", "/coach/settings", "/coach/invite"];

  for (const route of COACH_ROUTES) {
    test(`${route} returns 404 for unauthenticated visitors`, async ({ page }) => {
      const res = await page.goto(route);
      expect(res?.status()).toBe(404);
      // Must NOT redirect to login (that would reveal route existence)
      await expect(page).not.toHaveURL(/login/);
    });
  }
});

test.describe("Unauthenticated /admin/* access — 404 (non-enumerable)", () => {
  // Same policy as /coach — admin routes are non-enumerable.
  const ADMIN_ROUTES = ["/admin", "/admin/users", "/admin/coaches"];

  for (const route of ADMIN_ROUTES) {
    test(`${route} returns 404 for unauthenticated visitors`, async ({ page }) => {
      const res = await page.goto(route);
      expect(res?.status()).toBe(404);
      await expect(page).not.toHaveURL(/login/);
    });
  }
});

test.describe("Sign-in page", () => {
  test("renders the magic-link form without error", async ({ page }) => {
    // The sign-in form lives at /login. /auth/sign-in redirects there.
    await page.goto("/login");
    await expect(page).toHaveURL(/login/);
    await expect(page.locator("input[type=email]")).toBeVisible();
  });

  test("/auth/sign-in redirects to /login", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page).toHaveURL(/login/);
  });

  test("shows an error hint for an invalid email attempt", async ({ page }) => {
    await page.goto("/login");
    await page.locator("input[type=email]").fill("not-an-email");
    await page.getByRole("button", { name: /send|sign in|magic/i }).click();
    // Browser or app validation should flag the email
    const emailInput = page.locator("input[type=email]");
    const isInvalid = await emailInput.evaluate(
      (el) => !(el as HTMLInputElement).validity.valid
    );
    expect(isInvalid).toBe(true);
  });
});
