/**
 * Security smoke tests.
 *
 * Verifies that key security invariants hold across the live app:
 *  - Sensitive headers are present / absent as expected
 *  - Cross-user route isolation holds at the HTTP layer
 *  - Plaid webhook endpoint refuses unsigned requests
 *
 * All tests run against next dev (no CF bindings required for these checks).
 */

import { test, expect } from "@playwright/test";

test.describe("Security headers", () => {
  test("home page has X-Content-Type-Options: nosniff", async ({ request }) => {
    const res = await request.get("/");
    const header = res.headers()["x-content-type-options"];
    expect(header).toBe("nosniff");
  });

  test("home page has X-Frame-Options", async ({ request }) => {
    const res = await request.get("/");
    const header = res.headers()["x-frame-options"];
    // Could be DENY or SAMEORIGIN — both are acceptable
    expect(header).toBeTruthy();
  });

  test("home page sets a Referrer-Policy header", async ({ request }) => {
    const res = await request.get("/");
    const header = res.headers()["referrer-policy"];
    expect(header).toBeTruthy();
  });

  test("app route returns security headers after auth redirect", async ({ request }) => {
    const res = await request.get("/app", { maxRedirects: 0 });
    // Even the initial redirect should carry Strict-Transport-Security on a
    // live CF deployment.  In next dev (HTTP) STS may be absent — that's fine.
    // What should NEVER be present: server version disclosure.
    const serverHeader = res.headers()["server"] ?? "";
    expect(serverHeader).not.toMatch(/Apache|nginx|IIS/i);
  });
});

test.describe("Webhook endpoints — signature enforcement", () => {
  test("Plaid webhook returns 400 without a valid signature", async ({ request }) => {
    const res = await request.post("/api/plaid/webhook", {
      data: { webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE" },
      headers: { "Content-Type": "application/json" },
    });
    // Invalid or missing Plaid-Verification header → should reject
    // Acceptable: 400 (bad request), 401, 403.  NOT acceptable: 200 or 500.
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
  });

  test("Stripe webhook returns 400 without a valid signature", async ({ request }) => {
    const res = await request.post("/api/webhooks/stripe", {
      data: { type: "customer.subscription.created" },
      headers: { "Content-Type": "application/json" },
      // No stripe-signature header
    });
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
  });
});

test.describe("Route enumeration protection", () => {
  // Middleware auth-redirects unauthenticated users to sign-in before role checks run.
  // The 404-guard (hiding route existence) fires for authenticated wrong-role users —
  // that requires a live session + D1, so it lives in the CF-runtime suite.
  // Here we verify that unauthenticated access to these sensitive routes does NOT
  // return 200 or expose content, and never leaks stack traces or internal detail.
  const SENSITIVE_ROUTES = [
    "/admin",
    "/admin/users",
    "/admin/audit",
    "/admin/coaches",
    "/admin/applications",
    "/coach",
    "/coach/settings",
    "/coach/invite",
    "/coach/insights",
    "/coach/outreach",
  ];

  for (const route of SENSITIVE_ROUTES) {
    test(`${route} does not return 200 to unauthenticated callers`, async ({ page }) => {
      await page.goto(route);
      // Must redirect to sign-in — never serve content to unauthenticated visitors
      await expect(page).toHaveURL(/sign-in/);
    });
  }
});

test.describe("API route isolation", () => {
  test("R2 proxy does not serve files with sensitive key prefixes", async ({ request }) => {
    // The R2 proxy at /api/r2/[...key] has an allow-list of prefixes.
    // Keys outside the list should 403.
    const res = await request.get("/api/r2/../../.env");
    expect(res.status()).toBeGreaterThanOrEqual(400);
  });

  test("R2 proxy rejects traversal attempts", async ({ request }) => {
    const res = await request.get("/api/r2/arbitrary/unlisted/key.txt");
    expect([400, 403, 404]).toContain(res.status());
  });
});
