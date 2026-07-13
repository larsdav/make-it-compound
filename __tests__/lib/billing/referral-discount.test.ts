/**
 * Tests for PaddleBillingProvider.applyReferralDiscount — the give-a-month
 * referral reward discount (consumer + coach arms share this method).
 *
 * Pins the discount payload shape: Paddle REJECTS non-recurring discounts on
 * subscriptions (`subscription_one_off_discount_not_valid`, sandbox-verified
 * 2026-07-13), so "one billing period free" MUST be expressed as recur: true
 * + maximum_recurring_intervals: 1 — never recur: false. Also covers the
 * single-discount-slot skip and the effective_from attach.
 */

import { PaddleBillingProvider } from "@/lib/billing/providers/paddle";

interface Call { url: string; method: string; body: Record<string, unknown> | undefined }
let calls: Call[];

function jsonRes(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => ({ data }) } as unknown as Response;
}

beforeAll(() => {
  process.env.PADDLE_API_KEY = "pdl_test_key";
  process.env.PADDLE_ENV = "sandbox";
});

beforeEach(() => { calls = []; });

function mockFetch(opts: { existingDiscount?: { id: string } | null }) {
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ url: u, method, body });
    if (method === "GET" && u.includes("/subscriptions/")) {
      return jsonRes({ id: "sub_1", discount: opts.existingDiscount ?? null });
    }
    if (method === "POST" && u.includes("/discounts")) {
      return jsonRes({ id: "dsc_1" });
    }
    if (method === "PATCH" && u.includes("/subscriptions/")) {
      return jsonRes({ id: "sub_1" });
    }
    return jsonRes({});
  }) as unknown as typeof fetch;
}

describe("PaddleBillingProvider.applyReferralDiscount", () => {
  const provider = new PaddleBillingProvider();

  it("mints a recurring discount capped at ONE billing period (never recur: false)", async () => {
    mockFetch({});
    const res = await provider.applyReferralDiscount("sub_1", "monthly");
    expect(res).toEqual({ applied: true });

    const post = calls.find((c) => c.method === "POST");
    expect(post!.url).toContain("/discounts");
    expect(post!.body).toMatchObject({
      type: "percentage",
      amount: "100",
      recur: true,
      maximum_recurring_intervals: 1,
      enabled_for_checkout: false,
    });

    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch!.url).toContain("/subscriptions/sub_1");
    expect(patch!.body!.discount).toEqual({ id: "dsc_1", effective_from: "next_billing_period" });
  });

  it("annual plans get the prorated 1/12 (8.33%)", async () => {
    mockFetch({});
    await provider.applyReferralDiscount("sub_1", "annual");
    const post = calls.find((c) => c.method === "POST");
    expect(post!.body!.amount).toBe("8.33");
    expect(post!.body!.recur).toBe(true);
    expect(post!.body!.maximum_recurring_intervals).toBe(1);
  });

  it("skips (never overwrites) an occupied discount slot", async () => {
    mockFetch({ existingDiscount: { id: "dsc_promo" } });
    const res = await provider.applyReferralDiscount("sub_1", "monthly");
    expect(res).toEqual({ applied: false, skippedReason: "existing_discount" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});
