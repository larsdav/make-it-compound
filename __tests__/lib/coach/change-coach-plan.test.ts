/**
 * Regression tests for changeCoachPlan's downgrade guard.
 *
 * A coach must NOT be able to downgrade to a tier whose client cap is below
 * their current active client count — the webhook would lower client_limit
 * while existing connections remain, leaving the coach over-capacity at a
 * cheaper price (new invites blocked, excess clients still connected). Pro is
 * effectively unlimited so it never trips.
 */

import { changeCoachPlan } from "@/lib/coach/billing";
import { __resetBillingProviderForTests } from "@/lib/billing";

interface CoachSubRow {
  plan: string;
  status: string;
  trial_ends_at: string | null;
  billing_subscription_ref: string | null;
}
const mockState: { sub: CoachSubRow | null; activeClients: number } = { sub: null, activeClients: 0 };

jest.mock("@/lib/cf-context", () => ({
  getEnv: () => ({}),
  getEnvAsync: async () => ({
    DB_CORE: {
      prepare: (sql: string) => ({
        bind: () => ({
          first: async () => {
            if (/COUNT\(\*\)/i.test(sql)) return { n: mockState.activeClients };
            if (/FROM coach_subscriptions/i.test(sql)) return mockState.sub;
            return null;
          },
        }),
      }),
    },
  }),
}));

interface Call { url: string; method: string }
let calls: Call[];

function jsonRes(data: unknown) {
  return { ok: true, status: 200, json: async () => ({ data }) } as unknown as Response;
}

/** Mock GET /subscriptions/{id} → items, PATCH → echo (used by provider.changePlan). */
function mockFetch(items: { price: { id: string }; quantity: number }[], status = "active") {
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method });
    if (method === "GET" && u.includes("/subscriptions/")) {
      return jsonRes({ id: "sub_1", customer_id: "ctm_1", status, items });
    }
    if (method === "PATCH" && u.includes("/subscriptions/")) return jsonRes({ id: "sub_1" });
    return jsonRes({});
  }) as unknown as typeof fetch;
}

beforeAll(() => {
  process.env.PADDLE_API_KEY = "pdl_test_key";
  process.env.PADDLE_ENV = "sandbox";
  process.env.PADDLE_COACH_STARTER_PRICE_ID = "pri_starter";
  process.env.PADDLE_COACH_GROWTH_PRICE_ID = "pri_growth";
  process.env.PADDLE_COACH_PRO_PRICE_ID = "pri_pro";
  delete process.env.BILLING_PROVIDER;
});

beforeEach(() => {
  calls = [];
  mockState.sub = null;
  mockState.activeClients = 0;
  __resetBillingProviderForTests();
});

describe("changeCoachPlan downgrade guard", () => {
  it("blocks a downgrade that would leave the coach over the new client cap", async () => {
    mockState.sub = { plan: "growth", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockState.activeClients = 25; // over Starter's cap of 10
    mockFetch([{ price: { id: "pri_growth" }, quantity: 1 }]);

    const res = await changeCoachPlan("coach_1", "starter");
    expect(res).toEqual({ ok: false, error: "over_client_limit", activeClients: 25, limit: 10 });
    // Never reached Paddle — no in-place PATCH.
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("allows a downgrade when the coach is under the new cap", async () => {
    mockState.sub = { plan: "growth", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockState.activeClients = 8; // within Starter's cap of 10
    mockFetch([{ price: { id: "pri_growth" }, quantity: 1 }]);

    const res = await changeCoachPlan("coach_1", "starter");
    expect(res).toEqual({ ok: true });
    expect(calls.some((c) => c.method === "PATCH")).toBe(true);
  });

  it("allows an upgrade regardless of client count (new cap is higher)", async () => {
    mockState.sub = { plan: "starter", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockState.activeClients = 10;
    mockFetch([{ price: { id: "pri_starter" }, quantity: 1 }]);

    const res = await changeCoachPlan("coach_1", "growth");
    expect(res).toEqual({ ok: true });
    expect(calls.some((c) => c.method === "PATCH")).toBe(true);
  });
});
