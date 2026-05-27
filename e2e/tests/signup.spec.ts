/**
 * Sign-up and blog page tests.
 *
 * /signup is the individual self-serve conversion path — currently zero E2E
 * coverage. We test form presence, invite-token handling, and content state.
 *
 * /blog is Sanity-backed. In next dev the CMS is typically unavailable, so we
 * verify the graceful empty state rather than asserting on real post content.
 *
 * All tests run against next dev (no CF bindings needed).
 */

import { test, expect } from "@playwright/test";
import { requiresCfRuntime } from "../helpers";

// ── /signup — no invite token (standard self-serve path) ─────────────────────

test.describe("/signup — standard flow", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/signup");
    // Must not redirect to sign-in
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("shows the free-trial heading when there is no invite token", async ({ page }) => {
    await expect(
      page.getByRole("heading", { name: /start your free trial/i })
    ).toBeVisible();
  });

  test("has an email input field", async ({ page }) => {
    await expect(page.locator("input[type=email]")).toBeVisible();
  });

  // Signup uses magic-link — there is deliberately no password field.
  test("does not show a password field (magic-link only)", async ({ page }) => {
    await expect(page.locator("input[type=password]")).not.toBeAttached();
  });

  test("has a link to the sign-in page", async ({ page }) => {
    const loginLink = page.getByRole("link", { name: /log in|sign in/i });
    await expect(loginLink).toBeVisible();
    const href = await loginLink.getAttribute("href");
    expect(href).toMatch(/login|sign-in/);
  });

  test("has links to terms and privacy", async ({ page }) => {
    const terms   = page.getByRole("link", { name: /terms/i });
    const privacy = page.getByRole("link", { name: /privacy/i });
    await expect(terms.first()).toBeVisible();
    await expect(privacy.first()).toBeVisible();
  });

  test("does not show an error state on initial load", async ({ page }) => {
    await expect(
      page.getByText(/something went wrong|server error|failed/i)
    ).not.toBeVisible();
  });
});

// ── /signup?invite= — token handling ─────────────────────────────────────────

test.describe("/signup — invite token format handling", () => {
  test("malformed token (not 64 hex chars) is silently ignored — standard signup form shown", async ({ page }) => {
    // The page checks /^[a-f0-9]{64}$/i before touching the DB.
    // A malformed token is treated as no invite at all — no error, no crash.
    await page.goto("/signup?invite=this-token-is-not-valid-hex");
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(
      page.getByRole("heading", { name: /start your free trial/i })
    ).toBeVisible();
  });

  test("valid-format token that does not exist shows an error (CF runtime only)", async ({ page }) => {
    requiresCfRuntime(test);
    // A properly-formatted but non-existent 64-char hex token triggers the DB
    // lookup path and should surface an "Invitation not found" error inline.
    const fakeToken = "a".repeat(64);
    await page.goto(`/signup?invite=${fakeToken}`);
    await expect(page).not.toHaveURL(/sign-in/);
    await expect(
      page.getByText(/invitation not found|invalid|expired|no longer valid/i).first()
    ).toBeVisible();
  });
});

// ── /blog — Sanity CMS ────────────────────────────────────────────────────────

test.describe("/blog", () => {
  test("loads without a 500 error", async ({ page }) => {
    const res = await page.goto("/blog");
    expect(res?.status()).not.toBe(500);
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("renders a visible heading", async ({ page }) => {
    await page.goto("/blog");
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });

  test("shows content or a graceful empty state (not a blank page)", async ({ page }) => {
    await page.goto("/blog");
    // Posts render as <a href="/blog/..."> links; empty state shows "New posts coming soon."
    const hasContent = await page.locator('a[href^="/blog/"]').count() > 0;
    const hasEmptyState = await page.getByText(/New posts coming soon|coming soon/i).isVisible().catch(() => false);
    expect(hasContent || hasEmptyState).toBe(true);
  });
});

// ── /login page ───────────────────────────────────────────────────────────────

test.describe("/login", () => {
  test("renders the magic-link sign-in form", async ({ page }) => {
    await page.goto("/login");
    // /login is its own page (not a redirect alias) — shows a magic-link form
    await expect(page.locator("input[type=email]")).toBeVisible();
    await expect(page).not.toHaveURL(/sign-in|pricing|app\//);
  });
});
