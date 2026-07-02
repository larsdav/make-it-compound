/**
 * Tests for POST /api/coach/billing/checkout + createCoachCheckoutSession.
 *
 * BILL-3: an unset PADDLE_COACH_*_PRICE_ID must never leak the internal
 * "Missing price id for coach plan …" detail to an authenticated coach. The
 * helper returns the stable `billing_unconfigured` slug (specifics logged
 * server-side only) and the route maps it to the same 503 + generic copy the
 * consumer checkout route uses. Any other internal error string is likewise
 * never echoed — the route logs it and returns a generic `checkout_failed`.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const getApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({ getApiUser: (...a: unknown[]) => getApiUser(...a) }));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn().mockResolvedValue(undefined) }));

// Route-level tests drive the helper's RETURN VALUES; the helper itself is
// exercised via jest.requireActual below (with the provider mocked).
const createCoachCheckoutSession = jest.fn();
jest.mock("@/lib/coach/billing", () => ({
  createCoachCheckoutSession: (...a: unknown[]) => createCoachCheckoutSession(...a),
}));

// For the requireActual helper tests: the provider resolves no price id.
const resolvePriceRef = jest.fn();
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => ({ resolvePriceRef: (...a: unknown[]) => resolvePriceRef(...a) }),
}));

function buildRequest(body: unknown = { plan: "pro" }) {
  return new NextRequest("http://localhost/api/coach/billing/checkout", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body?: unknown) {
  const { POST } = await import("@/app/api/coach/billing/checkout/route");
  return POST(buildRequest(body));
}

describe("POST /api/coach/billing/checkout", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getApiUser.mockResolvedValue({ id: "coach-1", email: "coach@example.com" });
    // Approved coach passes the anti-enumeration gate.
    env.DB_CORE._stmt.first.mockResolvedValue({ application_status: "approved" });
  });

  it("maps billing_unconfigured to 503 with the stable code + generic copy (BILL-3)", async () => {
    createCoachCheckoutSession.mockResolvedValue({ url: null, error: "billing_unconfigured" });
    const res = await post();
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string; code?: string };
    expect(body.code).toBe("billing_unconfigured");
    // Same copy as the consumer checkout route — and no internal detail.
    expect(body.error).toBe("Billing not configured");
    expect(JSON.stringify(body)).not.toMatch(/missing price id/i);
    expect(JSON.stringify(body)).not.toMatch(/PADDLE/);
  });

  it("keeps already_subscribed → 409 with its stable code", async () => {
    createCoachCheckoutSession.mockResolvedValue({ url: null, error: "already_subscribed" });
    const res = await post();
    expect(res.status).toBe(409);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("already_subscribed");
  });

  it("never echoes an unrecognized internal error string to the client", async () => {
    // If the helper ever regressed into returning internal detail, the route
    // must still not forward it.
    createCoachCheckoutSession.mockResolvedValue({ url: null, error: 'Missing price id for coach plan "pro"' });
    const res = await post();
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string; code?: string };
    expect(body.code).toBe("checkout_failed");
    expect(body.error).toBe("Could not start checkout. Please try again.");
    expect(JSON.stringify(body)).not.toMatch(/missing price id/i);
  });

  it("returns the checkout url on success", async () => {
    createCoachCheckoutSession.mockResolvedValue({ url: "https://checkout.paddle.test/s/abc" });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: "https://checkout.paddle.test/s/abc" });
  });

  it("rejects an invalid plan with 400 invalid_plan", async () => {
    const res = await post({ plan: "platinum" });
    expect(res.status).toBe(400);
    expect(createCoachCheckoutSession).not.toHaveBeenCalled();
  });
});

describe("createCoachCheckoutSession — missing coach price id (BILL-3)", () => {
  it("returns the stable billing_unconfigured slug, never the internal detail", async () => {
    resolvePriceRef.mockReturnValue(null); // PADDLE_COACH_PRO_PRICE_ID unset
    const actual = jest.requireActual("@/lib/coach/billing") as typeof import("@/lib/coach/billing");
    const result = await actual.createCoachCheckoutSession({
      coachId:    "coach-1",
      coachEmail: "coach@example.com",
      plan:       "pro",
      successUrl: "https://x.test/ok",
      cancelUrl:  "https://x.test/cancel",
    });
    expect(result).toEqual({ url: null, error: "billing_unconfigured" });
  });
});
