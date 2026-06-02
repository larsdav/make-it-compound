/**
 * Health check endpoint tests.
 *
 * /api/health is gated by the x-health-token header (or Authorization: Bearer).
 * Correct tokens return { status: "ok", timestamp }.  Wrong/missing tokens
 * return 404 (the endpoint hides its own existence).
 *
 * The health check does a KV write-probe which fails in next dev (KV is a
 * remote binding).  The 200-response tests are therefore skipped unless we are
 * running against a CF-runtime target.
 */

import { test, expect } from "@playwright/test";
import { cfRuntime } from "../helpers";

test.describe("/api/health", () => {
  test("returns 404 when called without a token", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(404);
  });

  test("returns 404 for a wrong token", async ({ request }) => {
    const res = await request.get("/api/health", {
      headers: { "x-health-token": "definitely-not-the-right-secret" },
    });
    expect(res.status()).toBe(404);
  });

  test("returns 404 when Authorization header has wrong token", async ({ request }) => {
    const res = await request.get("/api/health", {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(res.status()).toBe(404);
  });

  // The following tests require KV (remote CF binding) — skip in next dev.

  test("returns 200 with correct token", async ({ request }) => {
    test.skip(!cfRuntime, "Health probe requires KV — run against CF runtime");

    const secret = process.env.HEALTH_CHECK_SECRET;
    if (!secret) {
      test.skip(true, "HEALTH_CHECK_SECRET not set");
      return;
    }
    const res = await request.get("/api/health", {
      headers: { "x-health-token": secret },
    });
    expect(res.status()).toBe(200);
    const body = await res.json() as { status?: string; timestamp?: string };
    expect(body.status).toBe("ok");
    expect(body.timestamp).toBeTruthy();
    // Response MUST NOT include env vars or sensitive detail
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/SUPABASE|PLAID|STRIPE|secret|key/i);
  });

  test("accepts Authorization: Bearer format", async ({ request }) => {
    test.skip(!cfRuntime, "Health probe requires KV — run against CF runtime");

    const secret = process.env.HEALTH_CHECK_SECRET;
    if (!secret) {
      test.skip(true, "HEALTH_CHECK_SECRET not set");
      return;
    }
    const res = await request.get("/api/health", {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(res.status()).toBe(200);
  });
});
