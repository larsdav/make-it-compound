/**
 * Unit tests for the Paddle provider's seat-overage charge-and-confirm path.
 * Mocks global.fetch (Paddle REST) — verifies:
 *   • the PATCH preserves the plan item (Paddle replaces items[] wholesale)
 *   • an immediate increase polls the transaction and SUCCEEDS on "completed"
 *   • a non-collected charge REVERTS the quantity and throws
 *     SeatPaymentDeclinedError (fail closed — sponsorClient rolls the seat back)
 */

import { PaddleBillingProvider } from "@/lib/billing/providers/paddle";
import { SeatPaymentDeclinedError } from "@/lib/billing";

interface Call { url: string; method: string; body: Record<string, unknown> | undefined }

let calls: Call[];
let txnStatus: string;

function jsonRes(data: unknown) {
  return { ok: true, status: 200, json: async () => ({ data }) } as unknown as Response;
}

beforeAll(() => {
  process.env.PADDLE_API_KEY = "pdl_test_key";
  process.env.PADDLE_ENV = "sandbox";
});

beforeEach(() => {
  calls = [];
  txnStatus = "completed";
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ url: u, method, body });
    if (method === "GET" && u.includes("/subscriptions/") && !u.includes("/transactions")) {
      return jsonRes({
        id: "sub_1", customer_id: "ctm_1", status: "active",
        items: [{ price: { id: "pri_plan" }, quantity: 1 }], // plan only — no seat yet
      });
    }
    if (method === "PATCH" && u.includes("/subscriptions/")) return jsonRes({ id: "sub_1" });
    if (method === "GET" && u.includes("/transactions")) return jsonRes([{ status: txnStatus }]);
    return jsonRes({});
  }) as unknown as typeof fetch;
});

const provider = new PaddleBillingProvider();

describe("PaddleBillingProvider.syncSeatQuantity — charge & confirm", () => {
  it("preserves the plan item and bills prorated_immediately on a confirmed increase", async () => {
    txnStatus = "completed";
    await expect(
      provider.syncSeatQuantity({
        subscriptionRef: "sub_1", seatPriceRef: "pri_seat", quantity: 1, chargeNowOnIncrease: true,
      }),
    ).resolves.toBeUndefined();

    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toBeDefined();
    const items = patch!.body!.items as { price_id: string; quantity: number }[];
    // plan item kept + seat added — never drop the plan.
    expect(items).toEqual(
      expect.arrayContaining([
        { price_id: "pri_plan", quantity: 1 },
        { price_id: "pri_seat", quantity: 1 },
      ]),
    );
    expect(patch!.body!.proration_billing_mode).toBe("prorated_immediately");
    // It polled the transaction.
    expect(calls.some((c) => c.url.includes("/transactions"))).toBe(true);
  });

  it("reverts the quantity and throws SeatPaymentDeclinedError when the charge isn't collected", async () => {
    txnStatus = "past_due";
    await expect(
      provider.syncSeatQuantity({
        subscriptionRef: "sub_1", seatPriceRef: "pri_seat", quantity: 1, chargeNowOnIncrease: true,
      }),
    ).rejects.toBeInstanceOf(SeatPaymentDeclinedError);

    const patches = calls.filter((c) => c.method === "PATCH");
    // Two PATCHes: the increase, then the revert.
    expect(patches.length).toBe(2);
    const revert = patches[1]!;
    expect(revert.body!.proration_billing_mode).toBe("do_not_bill");
    // Reverted to prevQty 0 → seat item dropped.
    const items = revert.body!.items as { price_id: string }[];
    expect(items.some((i) => i.price_id === "pri_seat")).toBe(false);
  });

  it("does NOT poll/charge on a background decrease (no chargeNow)", async () => {
    // Existing sub has a seat at qty 2; drop to 1 without charging.
    (global.fetch as jest.Mock).mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
      calls.push({ url: u, method, body });
      if (method === "GET" && u.includes("/subscriptions/") && !u.includes("/transactions")) {
        return jsonRes({
          id: "sub_1", customer_id: "ctm_1", status: "active",
          items: [{ price: { id: "pri_plan" }, quantity: 1 }, { price: { id: "pri_seat" }, quantity: 2 }],
        });
      }
      if (method === "PATCH" && u.includes("/subscriptions/")) return jsonRes({ id: "sub_1" });
      return jsonRes({});
    });

    await provider.syncSeatQuantity({
      subscriptionRef: "sub_1", seatPriceRef: "pri_seat", quantity: 1, chargeNowOnIncrease: false,
    });
    expect(calls.some((c) => c.url.includes("/transactions"))).toBe(false);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch!.body!.proration_billing_mode).toBe("do_not_bill");
  });
});
