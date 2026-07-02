/**
 * Tests for PaddleBillingProvider.refundProratedRemainder — the prorated
 * refund of the unused remainder of a subscription's current paid period.
 *
 * Used when a coach's coach plan (which bundles the consumer app) supersedes
 * their personal consumer sub: the unused days are refunded before cancel.
 * Mocks global.fetch (Paddle REST: GET /transactions, POST /adjustments) and
 * pins Date.now() so the proration fraction is deterministic.
 */

import { PaddleBillingProvider } from "@/lib/billing/providers/paddle";

interface Call { url: string; method: string; body: Record<string, unknown> | undefined }
let calls: Call[];

function jsonRes(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => ({ data }) } as unknown as Response;
}

const PERIOD_START = "2026-06-01T00:00:00.000Z";
const PERIOD_END = "2026-07-01T00:00:00.000Z"; // 30-day period
// Pin "now" to exactly the 15-day mark → 50% remaining.
const NOW = Date.parse("2026-06-16T00:00:00.000Z");

beforeAll(() => {
  process.env.PADDLE_API_KEY = "pdl_test_key";
  process.env.PADDLE_ENV = "sandbox";
});

let nowSpy: jest.SpyInstance;
beforeEach(() => {
  calls = [];
  nowSpy = jest.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => nowSpy.mockRestore());

/**
 * Mock the two Paddle calls. `txn` is what GET /transactions returns (as a
 * single-element list, or [] for none); `adjustmentResult` controls the POST.
 */
function mockFetch(opts: {
  txn: Record<string, unknown> | null;
  adjustment?: { ok: boolean; status?: number; code?: string };
}) {
  global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ url: u, method, body });
    if (method === "GET" && u.includes("/transactions")) {
      return jsonRes(opts.txn ? [opts.txn] : []);
    }
    if (method === "POST" && u.includes("/adjustments")) {
      const a = opts.adjustment ?? { ok: true };
      if (a.ok) return jsonRes({ id: "adj_1" });
      return { ok: false, status: a.status ?? 400, json: async () => ({ error: { code: a.code } }) } as unknown as Response;
    }
    return jsonRes({});
  }) as unknown as typeof fetch;
}

const completedTxn = (lineTotals: string[]) => ({
  id: "txn_1",
  billing_period: { starts_at: PERIOD_START, ends_at: PERIOD_END },
  details: { line_items: lineTotals.map((total, i) => ({ id: `li_${i}`, totals: { total } })) },
});

describe("PaddleBillingProvider.refundProratedRemainder", () => {
  const provider = new PaddleBillingProvider();

  it("refunds 50% of a single line at the half-period mark", async () => {
    mockFetch({ txn: completedTxn(["1200"]) }); // $12.00 charged
    const res = await provider.refundProratedRemainder("sub_1");
    expect(res).toEqual({ refundedCents: 600 }); // half of 1200
    const post = calls.find((c) => c.method === "POST");
    expect(post!.url).toContain("/adjustments");
    expect(post!.body!.action).toBe("refund");
    expect(post!.body!.transaction_id).toBe("txn_1");
    expect(post!.body!.items).toEqual([{ item_id: "li_0", type: "partial", amount: "600" }]);
  });

  it("prorates every line item and sums them", async () => {
    mockFetch({ txn: completedTxn(["1000", "500"]) }); // two lines
    const res = await provider.refundProratedRemainder("sub_1");
    // 50% each → 500 + 250 = 750
    expect(res).toEqual({ refundedCents: 750 });
    const items = calls.find((c) => c.method === "POST")!.body!.items as unknown[];
    expect(items).toHaveLength(2);
  });

  it("returns null (no refund, no POST) when there is no completed charge", async () => {
    mockFetch({ txn: null });
    const res = await provider.refundProratedRemainder("sub_1");
    expect(res).toBeNull();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("returns null when the period has already fully elapsed", async () => {
    nowSpy.mockReturnValue(Date.parse("2026-07-05T00:00:00.000Z")); // past period end
    mockFetch({ txn: completedTxn(["1200"]) });
    const res = await provider.refundProratedRemainder("sub_1");
    expect(res).toBeNull();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  // The three idempotency codes from Paddle's adjustments error reference — a
  // webhook retry after a partial supersede must no-op, not re-throw. (The
  // "already refunded" code is `..._item_has_already_been_fully_adjusted`, NOT
  // the intuitive `..._already_fully_refunded` which does not exist.)
  it.each([
    "adjustment_transaction_item_has_already_been_fully_adjusted",
    "adjustment_amount_above_remaining_allowed",
    "adjustment_transaction_invalid_status_for_refund",
  ])("is idempotent — %s resolves to null, not a throw", async (code) => {
    mockFetch({ txn: completedTxn(["1200"]), adjustment: { ok: false, status: 400, code } });
    const res = await provider.refundProratedRemainder("sub_1");
    expect(res).toBeNull();
  });

  it("rethrows a genuine adjustment error (not an idempotency code)", async () => {
    mockFetch({ txn: completedTxn(["1200"]), adjustment: { ok: false, status: 500, code: "internal_error" } });
    await expect(provider.refundProratedRemainder("sub_1")).rejects.toThrow();
  });
});
