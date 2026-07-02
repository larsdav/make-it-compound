/**
 * /api/transactions/transfer-pairs — the mobile mirror of the web transfer
 * review Server Actions. Verifies: auth, the camelCase list mapping, the
 * confirm/reject/unlink dispatch onto the SAME lib/transfers/pairing helpers,
 * the manual mark-as-transfer path, stable error codes
 * (`pair_not_found` / `transaction_not_found`), and cache busting.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const mockEnsureSystemCategories = jest.fn();
jest.mock("@/lib/categories/system", () => ({
  ensureSystemCategories: (...args: unknown[]) => mockEnsureSystemCategories(...args),
}));

const mockInvalidateRecurringCaches = jest.fn();
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...args: unknown[]) => mockInvalidateRecurringCaches(...args),
}));

const mockListSuggestedPairs   = jest.fn();
const mockConfirmPair          = jest.fn();
const mockRejectPair           = jest.fn();
const mockUnlinkPair           = jest.fn();
const mockMarkAsTransferManual = jest.fn();
jest.mock("@/lib/transfers/pairing", () => ({
  listSuggestedPairs:   (...args: unknown[]) => mockListSuggestedPairs(...args),
  confirmPair:          (...args: unknown[]) => mockConfirmPair(...args),
  rejectPair:           (...args: unknown[]) => mockRejectPair(...args),
  unlinkPair:           (...args: unknown[]) => mockUnlinkPair(...args),
  markAsTransferManual: (...args: unknown[]) => mockMarkAsTransferManual(...args),
}));

import { auditAction } from "@/lib/audit";

const USER = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "a@test.com" };
const PAIR_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TXN_ID  = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function collectionReq(body?: unknown) {
  return new NextRequest("http://localhost/api/transactions/transfer-pairs", {
    method: "POST",
    body: body !== undefined ? JSON.stringify(body) : "not-json",
    headers: { "Content-Type": "application/json" },
  });
}

function itemReq(body?: unknown) {
  return new NextRequest(`http://localhost/api/transactions/transfer-pairs/${PAIR_ID}`, {
    method: "POST",
    body: body !== undefined ? JSON.stringify(body) : "not-json",
    headers: { "Content-Type": "application/json" },
  });
}

const itemParams = (pairId: string = PAIR_ID) => ({ params: Promise.resolve({ pairId }) });

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue(USER);
  mockEnsureSystemCategories.mockResolvedValue({ accountTransferId: "cat-transfer" });
});

describe("GET /api/transactions/transfer-pairs", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { GET } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("maps listSuggestedPairs rows to the pinned camelCase shape", async () => {
    mockListSuggestedPairs.mockResolvedValue([
      {
        pair: {
          id: PAIR_ID,
          user_id: USER.id,
          outflow_txn_id: "out-1",
          inflow_txn_id: "in-1",
          amount_cents: 5000,
          detected_via: "heuristic",
          confidence: "medium",
          status: "suggested",
          created_at: "2026-06-30T00:00:00Z",
          confirmed_at: null,
        },
        outflow: { id: "out-1", date: "2026-06-29", name: "Chase Transfer", account_id: "acc-1", amount_cents: 5000 },
        inflow:  null,
      },
    ]);
    const { GET } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pairs: unknown[] };
    expect(body.pairs).toEqual([
      {
        id: PAIR_ID,
        amountCents: 5000,
        detectedVia: "heuristic",
        confidence: "medium",
        createdAt: "2026-06-30T00:00:00Z",
        outflow: { id: "out-1", date: "2026-06-29", name: "Chase Transfer", accountId: "acc-1", amountCents: 5000 },
        inflow: null,
      },
    ]);
    expect(mockListSuggestedPairs).toHaveBeenCalledWith(USER.id, env, 25);
  });
});

describe("POST /api/transactions/transfer-pairs (mark as transfer)", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { POST } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await POST(collectionReq({ txnId: TXN_ID }));
    expect(res.status).toBe(401);
  });

  it("400 on a non-uuid txnId", async () => {
    const { POST } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await POST(collectionReq({ txnId: "nope" }));
    expect(res.status).toBe(400);
  });

  it("404 transaction_not_found when the helper returns null", async () => {
    mockMarkAsTransferManual.mockResolvedValue(null);
    const { POST } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await POST(collectionReq({ txnId: TXN_ID }));
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("transaction_not_found");
  });

  it("marks, audits, and busts the txn-derived caches", async () => {
    mockMarkAsTransferManual.mockResolvedValue("pair-new");
    const { POST } = await import("@/app/api/transactions/transfer-pairs/route");
    const res = await POST(collectionReq({ txnId: TXN_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockMarkAsTransferManual).toHaveBeenCalledWith(TXN_ID, USER.id, "cat-transfer", env);
    expect(mockInvalidateRecurringCaches).toHaveBeenCalledWith(USER.id, env);
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "transfer.marked_manual", resourceId: "pair-new" }),
    );
  });
});

describe("POST /api/transactions/transfer-pairs/[pairId]", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "confirm" }), itemParams());
    expect(res.status).toBe(401);
  });

  it("400 on a non-uuid pair id", async () => {
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "confirm" }), itemParams("nope"));
    expect(res.status).toBe(400);
  });

  it("400 on an unknown action", async () => {
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "merge" }), itemParams());
    expect(res.status).toBe(400);
  });

  it("404 pair_not_found when the pair is missing or already handled", async () => {
    mockConfirmPair.mockResolvedValue(null);
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "confirm" }), itemParams());
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("pair_not_found");
  });

  it("confirm stamps via the system transfer category and busts caches", async () => {
    mockConfirmPair.mockResolvedValue({ outflow_txn_id: "out-1", inflow_txn_id: "in-1" });
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "confirm" }), itemParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockEnsureSystemCategories).toHaveBeenCalledWith(USER.id, env);
    expect(mockConfirmPair).toHaveBeenCalledWith(PAIR_ID, USER.id, "cat-transfer", env);
    expect(mockInvalidateRecurringCaches).toHaveBeenCalledWith(USER.id, env);
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action:   "transfer.pair_confirmed",
        metadata: { outflow_txn_id: "out-1", inflow_txn_id: "in-1" },
      }),
    );
  });

  it("reject routes to rejectPair and never touches the category helper", async () => {
    mockRejectPair.mockResolvedValue({ outflow_txn_id: "out-1", inflow_txn_id: "in-1" });
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "reject" }), itemParams());
    expect(res.status).toBe(200);
    expect(mockRejectPair).toHaveBeenCalledWith(PAIR_ID, USER.id, env);
    expect(mockEnsureSystemCategories).not.toHaveBeenCalled();
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "transfer.pair_rejected" }),
    );
  });

  it("unlink routes to unlinkPair", async () => {
    mockUnlinkPair.mockResolvedValue({ outflow_txn_id: "out-1", inflow_txn_id: null });
    const { POST } = await import("@/app/api/transactions/transfer-pairs/[pairId]/route");
    const res = await POST(itemReq({ action: "unlink" }), itemParams());
    expect(res.status).toBe(200);
    expect(mockUnlinkPair).toHaveBeenCalledWith(PAIR_ID, USER.id, env);
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "transfer.pair_unlinked" }),
    );
  });
});
