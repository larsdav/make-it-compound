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
let patched: boolean;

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
  patched = false;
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
    if (method === "PATCH" && u.includes("/subscriptions/")) {
      patched = true;
      return jsonRes({ id: "sub_1" });
    }
    if (method === "GET" && u.includes("/transactions")) {
      // Before the proration PATCH the only transaction is the pre-existing,
      // already-settled subscription charge. The proration PATCH spawns a NEW
      // transaction (different id), which is the only one the poll may confirm
      // on — proving we never confirm against the stale prior charge.
      return patched
        ? jsonRes([{ id: "txn_proration", status: txnStatus }])
        : jsonRes([{ id: "txn_existing", status: "completed" }]);
    }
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

  it("does NOT confirm on the pre-existing settled transaction (no new proration txn) → fails closed", async () => {
    // Simulate the proration PATCH NOT spawning a new transaction: the latest
    // transaction stays the already-completed prior charge. The poll must never
    // treat that stale 'completed' as confirmation — it should time out, revert,
    // and throw, so a seat is never granted without the proration being paid.
    (global.fetch as jest.Mock).mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
      calls.push({ url: u, method, body });
      if (method === "GET" && u.includes("/subscriptions/") && !u.includes("/transactions")) {
        return jsonRes({
          id: "sub_1", customer_id: "ctm_1", status: "active",
          items: [{ price: { id: "pri_plan" }, quantity: 1 }],
        });
      }
      if (method === "PATCH" && u.includes("/subscriptions/")) return jsonRes({ id: "sub_1" });
      // Latest transaction is ALWAYS the pre-existing settled one — no new txn.
      if (method === "GET" && u.includes("/transactions")) {
        return jsonRes([{ id: "txn_existing", status: "completed" }]);
      }
      return jsonRes({});
    });

    // Fake timers so the poll's inter-attempt delays don't burn real seconds.
    jest.useFakeTimers();
    try {
      const p = provider
        .syncSeatQuantity({
          subscriptionRef: "sub_1", seatPriceRef: "pri_seat", quantity: 1, chargeNowOnIncrease: true,
        })
        .catch((e) => e);
      await jest.runAllTimersAsync();
      expect(await p).toBeInstanceOf(SeatPaymentDeclinedError);
    } finally {
      jest.useRealTimers();
    }
    // Reverted (do_not_bill) after failing to confirm a new charge.
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches.length).toBe(2);
    expect(patches[1]!.body!.proration_billing_mode).toBe("do_not_bill");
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
