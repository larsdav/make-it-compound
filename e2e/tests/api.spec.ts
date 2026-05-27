/**
 * API endpoint smoke tests.
 *
 * Checks that:
 *  - Protected endpoints correctly return 401/403 when unauthenticated
 *  - Admin API routes return 401 when unauthenticated
 *  - The error response shape is JSON with an `error` field
 *
 * Endpoints that require D1/KV/Cache bindings (fund search, semantic search)
 * are excluded from the next-dev suite — they are exercised in the
 * CF-runtime test run.
 *
 * All tests in this file run against next dev (no CF bindings needed).
 */

import { test, expect } from "@playwright/test";

const JSON_HEADERS = { "Content-Type": "application/json" };

// ── Protected GET endpoints — must return 401 ─────────────────────────────────

test.describe("Protected GET endpoints — auth enforcement", () => {
  const PROTECTED_GET = [
    "/api/transactions",
    "/api/accounts",
    "/api/budget",
    "/api/categories",
    "/api/profile",
    "/api/reports/monthly",
    "/api/wins/latest",
    "/api/transactions/export",
    "/api/auth/ping",       // session-check endpoint, requires auth
  ];

  for (const path of PROTECTED_GET) {
    test(`GET ${path} → 401`, async ({ request }) => {
      const res = await request.get(path);
      expect([401, 403]).toContain(res.status());
    });
  }
});

// ── Protected POST endpoints — must return 401 ────────────────────────────────

test.describe("Protected POST endpoints — auth enforcement", () => {
  const PROTECTED_POST: Array<[string, Record<string, unknown>]> = [
    ["/api/coach/connect",         { code: "MIC-XXXXXX" }],
    ["/api/plaid/link-token/create", {}],
    ["/api/share/create",          {}],
    ["/api/admin/invite",          { email: "test@test.com" }],
  ];

  for (const [path, body] of PROTECTED_POST) {
    test(`POST ${path} → 401`, async ({ request }) => {
      const res = await request.post(path, {
        data: body,
        headers: JSON_HEADERS,
      });
      expect([401, 403]).toContain(res.status());
    });
  }
});

// ── Protected PUT endpoints ───────────────────────────────────────────────────

test.describe("Protected PUT endpoints — auth enforcement", () => {
  test("PUT /api/tax-inputs → 401", async ({ request }) => {
    const res = await request.put("/api/tax-inputs", {
      data: {},
      headers: JSON_HEADERS,
    });
    expect([401, 403]).toContain(res.status());
  });
});

// ── Admin page routes — redirect for unauthenticated visitors ────────────────
// Unauthenticated requests are redirected to sign-in by middleware before the
// 404-guard (which hides route existence for wrong-role authenticated users) runs.
// The 404 for unauthorized access is tested separately in the CF-runtime suite
// using authenticated fixtures with incorrect roles.

test.describe("Admin page routes — redirect unauthenticated visitors", () => {
  const ADMIN_PAGES = [
    "/admin",
    "/admin/users",
    "/admin/coaches",
    "/admin/audit",
    "/admin/applications",
  ];

  for (const path of ADMIN_PAGES) {
    test(`page ${path} → sign-in redirect`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/sign-in/);
    });
  }
});

// ── API error response shape ──────────────────────────────────────────────────

test.describe("API error response shape", () => {
  test("protected endpoint returns { error } JSON, not HTML", async ({ request }) => {
    const res = await request.get("/api/transactions", {
      headers: { Accept: "application/json" },
    });
    expect(res.status()).toBe(401);
    const contentType = res.headers()["content-type"] ?? "";
    expect(contentType).toContain("json");
    const body = await res.json() as { error?: string };
    expect(body).toHaveProperty("error");
  });

  test("401 body never contains a stack trace", async ({ request }) => {
    const res = await request.get("/api/accounts");
    const text = await res.text();
    expect(text).not.toMatch(/at Object\.|at async |node:internal/);
  });
});
