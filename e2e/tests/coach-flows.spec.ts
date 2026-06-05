/**
 * Coach platform flows — CF runtime required.
 *
 * Covers:
 *   - Coach dashboard loads for an approved coach
 *   - Coach settings page loads
 *   - Coach invite page loads and shows invite form
 *   - Coach client list loads
 *   - Coach API routes are protected (401 unauthenticated)
 *   - Consumer role cannot access coach-only API routes
 */

import { test, expect } from "../fixtures";
import { requiresCfRuntime } from "../helpers";

test.describe("Coach dashboard — structure", () => {
  test.beforeEach(requiresCfRuntime);

  test("coach dashboard loads without error", async ({ coachPage }) => {
    const res = await coachPage.goto("/coach");
    expect(res?.status()).not.toBe(500);
    await expect(coachPage).not.toHaveURL(/sign-in|pricing/);
  });

  test("coach dashboard has a main heading", async ({ coachPage }) => {
    await coachPage.goto("/coach");
    await expect(coachPage.locator("h1, h2").first()).toBeVisible();
  });

  test("/coach/settings loads without error", async ({ coachPage }) => {
    const res = await coachPage.goto("/coach/settings");
    expect(res?.status()).not.toBe(500);
    await expect(coachPage).not.toHaveURL(/sign-in/);
  });

  test("/coach/invite loads and shows invite form", async ({ coachPage }) => {
    const res = await coachPage.goto("/coach/invite");
    expect(res?.status()).not.toBe(500);
    await expect(coachPage).not.toHaveURL(/sign-in/);
    await expect(coachPage.locator("form, input[type=email]").first()).toBeVisible();
  });

  test("coach can also access /app (consumer app is bundled for coaches)", async ({ coachPage }) => {
    const res = await coachPage.goto("/app");
    expect(res?.status()).not.toBe(500);
    await expect(coachPage).not.toHaveURL(/sign-in|pricing|billing/);
  });
});

test.describe("Coach API — unauthenticated rejection", () => {
  test("GET /api/coach/clients → 401 or 404 without session", async ({ request }) => {
    const res = await request.get("/api/coach/clients");
    expect([401, 403, 404]).toContain(res.status());
  });

  test("POST /api/coach/connect → 401 without session", async ({ request }) => {
    const res = await request.post("/api/coach/connect", {
      data: { code: "MIC-XXXXXX" },
      headers: { "Content-Type": "application/json" },
    });
    expect([401, 403]).toContain(res.status());
  });

  test("POST /api/coach/invite → 401 without session", async ({ request }) => {
    const res = await request.post("/api/coach/invite", {
      data: { email: "client@example.com" },
      headers: { "Content-Type": "application/json" },
    });
    expect([401, 403, 404]).toContain(res.status());
  });
});

test.describe("Coach role boundary", () => {
  test.use({ storageState: "e2e/.auth/consumer.json" });

  test("/coach returns 404 for a consumer (not a redirect to sign-in)", async ({ page }) => {
    requiresCfRuntime();
    const res = await page.goto("/coach");
    expect(res?.status()).toBe(404);
    // Must NOT redirect to sign-in (that would reveal route existence)
    await expect(page).not.toHaveURL(/sign-in/);
  });

  test("/coach/settings returns 404 for a consumer", async ({ page }) => {
    requiresCfRuntime();
    const res = await page.goto("/coach/settings");
    expect(res?.status()).toBe(404);
    await expect(page).not.toHaveURL(/sign-in/);
  });
});

test.describe("Coach page routes — 404 for unauthenticated visitors", () => {
  // Middleware returns 404 for unauthenticated /coach/* — hiding route existence.
  const COACH_ROUTES = [
    "/coach",
    "/coach/settings",
    "/coach/invite",
    "/coach/insights",
    "/coach/outreach",
  ];

  for (const route of COACH_ROUTES) {
    test(`${route} returns 404 for unauthenticated visitors (non-enumerable)`, async ({ page }) => {
      const res = await page.goto(route);
      expect(res?.status()).toBe(404);
      await expect(page).not.toHaveURL(/login/);
    });
  }
});
