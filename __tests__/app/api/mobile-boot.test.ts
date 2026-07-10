/**
 * GET /api/mobile/boot — consolidated cold-start payload.
 *
 *   1. 401 unauthenticated
 *   2. Returns user id + email
 *   3. profile is null when row missing; computed avatarUrl when present
 *   4. subscription camelCased; null when no row
 *   5. gate is "allow" for trialing sub; "redirect" otherwise (+ gateRedirect)
 *   6. coach trialing sub overrides cancelled consumer sub (coach bundling)
 *   7. unreadCount surfaces from notifications
 *   8. Cache-Control is no-store
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

const subMock = jest.fn();
// Fire-and-forget gate-cache warm (2026-07-10) — boot writes the same shape
// middleware.ts warms on a web cache-miss. Not under test here (covered by
// its own assertions below); just needs to exist so `void setCachedGateRows(...)`
// doesn't throw "is not a function" against the mocked module.
const setCachedGateRowsMock = jest.fn();
jest.mock("@/lib/subscription", () => ({
  getSubscription:     (...args: unknown[]) => subMock(...args),
  setCachedGateRows:   (...args: unknown[]) => setCachedGateRowsMock(...args),
}));

const unreadMock = jest.fn();
jest.mock("@/lib/notifications", () => ({
  countUnread: (...args: unknown[]) => unreadMock(...args),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  unreadMock.mockResolvedValue(0);
  subMock.mockResolvedValue({
    id: "s1", user_id: USER_A,
    billing_customer_ref: null, billing_subscription_ref: null,
    plan: "free_trial", status: "trialing",
    trial_ends_at: "2099-01-01T00:00:00Z",
    current_period_ends_at: null, cancelled_at: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  });

  // DB_CORE returns null for profile + no coach sub by default
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
});

describe("GET /api/mobile/boot", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns user + null profile when profiles row missing", async () => {
    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.user).toEqual({ id: USER_A, email: "a@test.com" });
    expect(json.profile).toBeNull();
  });

  it("hydrates profile row with computed avatarUrl + camelCase keys", async () => {
    env.DB_CORE._stmt.first.mockImplementation(() => {
      // First call is profiles; second is coach_subscriptions (return null)
      return Promise.resolve(env.DB_CORE._stmt.first.mock.calls.length === 1 ? {
        full_name: "Alex Park",
        avatar_r2_key: "avatars/abc.webp",
        onboarding_completed_at: "2026-05-01T00:00:00Z",
        household_size: 2,
        monthly_income_cents: 500_000,
      } : null);
    });
    const { GET } = await import("@/app/api/mobile/boot/route");
    const json = await (await GET()).json() as Record<string, unknown>;
    expect(json.profile).toEqual({
      fullName:              "Alex Park",
      avatarUrl:             "/api/r2/avatars/abc.webp",
      onboardingCompletedAt: "2026-05-01T00:00:00Z",
      householdSize:         2,
      monthlyIncomeCents:    500_000,
    });
  });

  it("gate=allow when consumer subscription is trialing", async () => {
    const { GET } = await import("@/app/api/mobile/boot/route");
    const json = await (await GET()).json() as Record<string, unknown>;
    expect(json.gate).toBe("allow");
    expect(json.gateReason).toBeNull();
    expect((json.subscription as Record<string, unknown>).plan).toBe("free_trial");
    expect((json.subscription as Record<string, unknown>).status).toBe("trialing");
  });

  it("gate=redirect with /app/reactivate when sub is cancelled and no coach sub", async () => {
    subMock.mockResolvedValue({
      id: "s1", user_id: USER_A,
      billing_customer_ref: null, billing_subscription_ref: null,
      plan: "monthly", status: "cancelled",
      trial_ends_at: null, current_period_ends_at: null,
      cancelled_at: "2026-05-01T00:00:00Z",
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-05-01T00:00:00Z",
    });
    const { GET } = await import("@/app/api/mobile/boot/route");
    const json = await (await GET()).json() as Record<string, unknown>;
    expect(json.gate).toBe("redirect");
    // Cancelled users → /app/reactivate (Gap 5 post-cancellation landing),
    // not /pricing.
    expect(json.gateRedirect).toBe("/app/reactivate");
    expect(json.gateReason).toBe("cancelled");
  });

  it("coach trialing sub grants access even when consumer sub is cancelled (bundling)", async () => {
    subMock.mockResolvedValue({
      id: "s1", user_id: USER_A,
      billing_customer_ref: null, billing_subscription_ref: null,
      plan: "monthly", status: "cancelled",
      trial_ends_at: null, current_period_ends_at: null,
      cancelled_at: "2026-05-01T00:00:00Z",
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-05-01T00:00:00Z",
    });
    let callIdx = 0;
    env.DB_CORE._stmt.first.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) return Promise.resolve(null);            // profile
      return Promise.resolve({                                      // coach sub
        status: "trialing", trial_ends_at: "2099-01-01T00:00:00Z",
        current_period_ends_at: null,
      });
    });
    const { GET } = await import("@/app/api/mobile/boot/route");
    const json = await (await GET()).json() as Record<string, unknown>;
    expect(json.gate).toBe("allow");
  });

  it("surfaces unreadCount and server.time", async () => {
    unreadMock.mockResolvedValue(7);
    const { GET } = await import("@/app/api/mobile/boot/route");
    const json = await (await GET()).json() as Record<string, unknown>;
    expect(json.unreadCount).toBe(7);
    expect(typeof (json.server as Record<string, unknown>).time).toBe("string");
  });

  it("response is uncacheable (Cache-Control: no-store)", async () => {
    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("retries the gate-critical fanout on a transient D1 overload and still boots 200", async () => {
    // D1 sheds requests under load with this exact message. It's a backpressure
    // rejection (nothing executed), so the boot must retry rather than 500.
    let firstCalls = 0;
    env.DB_CORE._stmt.first.mockImplementation(() => {
      firstCalls += 1;
      // The very first statement of the very first attempt throws; the retried
      // batch resolves cleanly (all rows null).
      if (firstCalls === 1) {
        return Promise.reject(
          new Error("D1_ERROR: D1 DB is overloaded. Requests queued for too long."),
        );
      }
      return Promise.resolve(null);
    });

    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.status).toBe(200);
    // The batch was re-issued, so first() ran more than the 3 statements of a
    // single clean attempt.
    expect(firstCalls).toBeGreaterThan(3);
  });

  it("500s when a fanout read fails with a non-transient (deterministic) error", async () => {
    env.DB_CORE._stmt.first.mockRejectedValue(
      new Error("D1_ERROR: no such column: bogus"),
    );
    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.status).toBe(500);
  });

  it("degrades the cosmetic unread count to 0 instead of failing the boot", async () => {
    unreadMock.mockRejectedValue(new Error("notifications DB blip"));
    const { GET } = await import("@/app/api/mobile/boot/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.unreadCount).toBe(0);
  });

  it("gate=allow for the founder admin even with a cancelled consumer sub and no coach sub", async () => {
    const originalAdminEmail = process.env.ADMIN_EMAIL;
    process.env.ADMIN_EMAIL = "a@test.com";
    subMock.mockResolvedValue({
      id: "s1", user_id: USER_A,
      billing_customer_ref: null, billing_subscription_ref: null,
      plan: "monthly", status: "cancelled",
      trial_ends_at: null, current_period_ends_at: null,
      cancelled_at: "2026-05-01T00:00:00Z",
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-05-01T00:00:00Z",
    });
    // profiles lookups: the fanout's own profile read returns null; the
    // isPlatformAdmin check's own `SELECT role FROM profiles` read must see
    // role='admin' for the bypass to fire.
    env.DB_CORE._stmt.first.mockImplementation(() => Promise.resolve({ role: "admin" }));
    try {
      const { GET } = await import("@/app/api/mobile/boot/route");
      const json = await (await GET()).json() as Record<string, unknown>;
      expect(json.gate).toBe("allow");
      expect(json.gateReason).toBeNull();
      expect(json.gateRedirect).toBeNull();
    } finally {
      if (originalAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
      else process.env.ADMIN_EMAIL = originalAdminEmail;
    }
  });
});
