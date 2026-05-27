/**
 * Auth gate tests — redirect behaviour for unauthenticated users.
 *
 * These tests do NOT use any auth fixtures; they verify that the middleware
 * correctly blocks and redirects requests to protected zones.  All tests run
 * against next dev (no CF bindings needed — middleware redirects unauthenticated
 * requests before any D1 access occurs).
 */

import { test, expect } from "@playwright/test";

test.describe("Unauthenticated /app/* access", () => {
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

  test("/app/budget redirects to sign-in", async ({ page }) => {
    await page.goto("/app/budget");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/app/accounts redirects to sign-in", async ({ page }) => {
    await page.goto("/app/accounts");
    await expect(page).toHaveURL(/sign-in/);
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

test.describe("Unauthenticated /coach/* access", () => {
  // Middleware redirects unauthenticated users to sign-in before role checks run.
  // The 404 behaviour (hiding route existence) applies only to authenticated
  // users whose role doesn't grant access — not to unauthenticated visitors.
  test("/coach redirects to sign-in for unauthenticated visitors", async ({ page }) => {
    await page.goto("/coach");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/coach/settings redirects to sign-in", async ({ page }) => {
    await page.goto("/coach/settings");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/coach/invite redirects to sign-in", async ({ page }) => {
    await page.goto("/coach/invite");
    await expect(page).toHaveURL(/sign-in/);
  });
});

test.describe("Unauthenticated /admin/* access", () => {
  // Same as /coach — unauthenticated requests hit the auth redirect in middleware
  // before the 404-guard logic runs.
  test("/admin redirects to sign-in for unauthenticated visitors", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/admin/users redirects to sign-in", async ({ page }) => {
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/sign-in/);
  });

  test("/admin/coaches redirects to sign-in", async ({ page }) => {
    await page.goto("/admin/coaches");
    await expect(page).toHaveURL(/sign-in/);
  });
});

test.describe("Sign-in page", () => {
  test("renders the magic-link form without error", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page).toHaveURL(/sign-in/);
    await expect(page.locator("input[type=email]")).toBeVisible();
  });

  test("shows an error hint for an invalid email attempt", async ({ page }) => {
    await page.goto("/auth/sign-in");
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
