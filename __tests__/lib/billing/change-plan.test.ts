/**
 * Tests for in-place plan switching (monthly↔annual for consumers,
 * starter/growth/pro for coaches) — the path that had ZERO coverage and was
 * the source of the "Could not change your plan" failure.
 *
 *   • PaddleBillingProvider.changePlan: swaps ONLY the plan item (keeps the
 *     seat add-on), and prorates immediately on an active sub vs. next-period
 *     on a trial. Mocks global.fetch (Paddle REST).
 *   • changeConsumerPlan: the guard logic (no live sub / same plan / success)
 *     that the route maps to stable error codes.
 */

import { PaddleBillingProvider } from "@/lib/billing/providers/paddle";
import { __resetBillingProviderForTests } from "@/lib/billing";

// ── cf-context mock (DB_CORE.prepare().bind().first()) ──────────────────────
interface SubRow {
  plan: string | null;
  plan_tier: string | null;
  status: string;
  trial_ends_at: string | null;
  billing_subscription_ref: string | null;
}
const mockHolder: { subRow: SubRow | null } = { subRow: null };
jest.mock("@/lib/cf-context", () => ({
  getEnv: () => ({}),
  getEnvAsync: async () => ({
    DB_CORE: {
      prepare: () => ({ bind: () => ({ first: async () => mockHolder.subRow }) }),
    },
  }),
}));

interface Call { url: string; method: string; body: Record<string, unknown> | undefined }
let calls: Call[];

function jsonRes(data: unknown) {
  return { ok: true, status: 200, json: async () => ({ data }) } as unknown as Response;
}

beforeAll(() => {
  process.env.PADDLE_API_KEY = "pdl_test_key";
  process.env.PADDLE_ENV = "sandbox";
  process.env.PADDLE_MONTHLY_PRICE_ID = "pri_monthly";
  process.env.PADDLE_ANNUAL_PRICE_ID = "pri_annual";
  process.env.PADDLE_PLUS_MONTHLY_PRICE_ID = "pri_plus_monthly";
  process.env.PADDLE_PLUS_ANNUAL_PRICE_ID = "pri_plus_annual";
  process.env.PADDLE_COACH_STARTER_PRICE_ID = "pri_starter";
  process.env.PADDLE_COACH_GROWTH_PRICE_ID = "pri_growth";
  process.env.PADDLE_COACH_PRO_PRICE_ID = "pri_pro";
  process.env.PADDLE_COACH_SEAT_PRICE_ID = "pri_seat";
  delete process.env.BILLING_PROVIDER; // defaults to paddle
});

beforeEach(() => {
  calls = [];
  mockHolder.subRow = null;
  __resetBillingProviderForTests();
});

/** Mock GET /subscriptions/{id} to return `items`, PATCH to echo. */
function mockFetch(items: { price: { id: string }; quantity: number }[], status = "active") {
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ url: u, method, body });
    if (method === "GET" && u.includes("/subscriptions/")) {
      return jsonRes({ id: "sub_1", customer_id: "ctm_1", status, items });
    }
    if (method === "PATCH" && u.includes("/subscriptions/")) return jsonRes({ id: "sub_1" });
    return jsonRes({});
  }) as unknown as typeof fetch;
}

describe("PaddleBillingProvider.changePlan", () => {
  const provider = new PaddleBillingProvider();

  it("swaps only the plan item, keeping the seat add-on, and prorates immediately on an active sub", async () => {
    mockFetch([
      { price: { id: "pri_starter" }, quantity: 1 },
      { price: { id: "pri_seat" }, quantity: 3 },
    ], "active");

    await provider.changePlan("sub_1", "pri_growth");

    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toBeDefined();
    const sentItems = patch!.body!.items as { price_id: string; quantity: number }[];
    // Plan swapped starter→growth, seat add-on + quantity preserved.
    expect(sentItems).toEqual(
      expect.arrayContaining([
        { price_id: "pri_growth", quantity: 1 },
        { price_id: "pri_seat", quantity: 3 },
      ]),
    );
    // Old plan price is gone.
    expect(sentItems.some((i) => i.price_id === "pri_starter")).toBe(false);
    expect(patch!.body!.proration_billing_mode).toBe("prorated_immediately");
  });

  it("uses do_not_bill on a trialing sub (Paddle rejects prorated modes mid-trial)", async () => {
    mockFetch([{ price: { id: "pri_monthly" }, quantity: 1 }], "trialing");

    await provider.changePlan("sub_1", "pri_annual");

    const patch = calls.find((c) => c.method === "PATCH");
    const sentItems = patch!.body!.items as { price_id: string }[];
    expect(sentItems.some((i) => i.price_id === "pri_annual")).toBe(true);
    expect(sentItems.some((i) => i.price_id === "pri_monthly")).toBe(false);
    // A prorated/full mode mid-trial → `subscription_trialing_items_update_invalid_options`.
    expect(patch!.body!.proration_billing_mode).toBe("do_not_bill");
  });

  it("adds the new plan item even if the current items are unrecognised", async () => {
    mockFetch([{ price: { id: "pri_unknown_legacy" }, quantity: 1 }], "active");
    await provider.changePlan("sub_1", "pri_annual");
    const patch = calls.find((c) => c.method === "PATCH");
    const sentItems = patch!.body!.items as { price_id: string }[];
    expect(sentItems.some((i) => i.price_id === "pri_annual")).toBe(true);
  });
});

describe("changeConsumerPlan", () => {
  async function run(target: { plan?: "monthly" | "annual"; tier?: "base" | "plus" }) {
    const { changeConsumerPlan } = await import("@/lib/billing/consumer");
    return changeConsumerPlan("user_1", target);
  }

  /** The price_id sent on the in-place PATCH (the resolved target price). */
  function patchedPlanPrice(): string | undefined {
    const patch = calls.find((c) => c.method === "PATCH");
    const items = (patch?.body?.items ?? []) as { price_id: string }[];
    // The target price is whichever item isn't the seat add-on.
    return items.find((i) => i.price_id !== "pri_seat")?.price_id;
  }

  it("returns no_active_subscription when there is no billing subscription ref", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "base", status: "active", trial_ends_at: null, billing_subscription_ref: null };
    mockFetch([]);
    expect(await run({ plan: "annual" })).toEqual({ ok: false, error: "no_active_subscription" });
    // Never called Paddle.
    expect(calls.length).toBe(0);
  });

  it("returns no_active_subscription for a cancelled row", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "base", status: "cancelled", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([]);
    expect(await run({ plan: "annual" })).toEqual({ ok: false, error: "no_active_subscription" });
    expect(calls.length).toBe(0);
  });

  it("returns same_plan when already on the target plan + tier", async () => {
    mockHolder.subRow = { plan: "annual", plan_tier: "base", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([]);
    expect(await run({ plan: "annual" })).toEqual({ ok: false, error: "same_plan" });
    expect(calls.length).toBe(0);
  });

  it("returns same_plan when a Plus user 'upgrades' to Plus again", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "plus", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([]);
    expect(await run({ tier: "plus" })).toEqual({ ok: false, error: "same_plan" });
    expect(calls.length).toBe(0);
  });

  it("drives the provider change and returns ok on a live sub switching plans", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "base", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([{ price: { id: "pri_monthly" }, quantity: 1 }], "active");
    expect(await run({ plan: "annual" })).toEqual({ ok: true });
    // GET + PATCH happened.
    expect(calls.some((c) => c.method === "GET")).toBe(true);
    expect(calls.some((c) => c.method === "PATCH")).toBe(true);
  });

  // Regression (Bug 2): a Plus subscriber switching billing cycle must STAY on
  // Plus — the cycle change preserves the tier instead of silently resolving
  // the base price and downgrading them.
  it("keeps a Plus subscriber on Plus when switching monthly→annual", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "plus", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([{ price: { id: "pri_plus_monthly" }, quantity: 1 }], "active");
    expect(await run({ plan: "annual" })).toEqual({ ok: true });
    // Resolved to the PLUS annual price, not the base annual price.
    expect(patchedPlanPrice()).toBe("pri_plus_annual");
  });

  // Regression (Bug 1): a base→Plus tier upgrade on a live sub is an in-place
  // PATCH on the SAME subscription (never a second checkout → no duplicate
  // subscription), and preserves the existing billing cycle.
  it("upgrades base→Plus in place on the same subscription, preserving the cycle", async () => {
    mockHolder.subRow = { plan: "monthly", plan_tier: "base", status: "active", trial_ends_at: null, billing_subscription_ref: "sub_1" };
    mockFetch([{ price: { id: "pri_monthly" }, quantity: 1 }], "active");
    expect(await run({ tier: "plus" })).toEqual({ ok: true });
    // PATCH on the existing sub (not a POST /transactions checkout) to the PLUS
    // MONTHLY price — cycle preserved.
    expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/subscriptions/sub_1"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/transactions"))).toBe(false);
    expect(patchedPlanPrice()).toBe("pri_plus_monthly");
  });
});
