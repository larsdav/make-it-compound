/**
 * Tests for the mutating transfer-pairing helpers' cache-bust contract
 * (production-readiness audit 2026-07-01, TXN-1).
 *
 * confirmPair / unlinkPair / markAsTransferManual UPDATE
 * transactions.category_id into/out of the transfer-exclusion set, which
 * every KV-cached transaction-derived aggregate (dashboard cash-flow,
 * prev-3-month spend, recurring, wealth-building) keys off. The helpers
 * OWN the `invalidateRecurringCaches` call so no caller (Server Action,
 * REST mirror) can forget it. rejectPair writes only transfer_pairs and
 * must NOT bust.
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const mockInvalidate = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...a: unknown[]) => mockInvalidate(...a),
}));

const dbLedger = mockD1Database();
const env = { DB_LEDGER: dbLedger } as unknown as Parameters<
  typeof import("@/lib/transfers/pairing").confirmPair
>[3];

import {
  confirmPair,
  rejectPair,
  unlinkPair,
  markAsTransferManual,
} from "@/lib/transfers/pairing";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAIR_ID = "pppppppp-pppp-4ppp-8ppp-pppppppppp01";
const TXN_ID  = "tttttttt-tttt-4ttt-8ttt-tttttttttt01";
const XFER_CAT = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

beforeEach(() => {
  jest.clearAllMocks();
  dbLedger.prepare.mockReturnValue(dbLedger._stmt);
  dbLedger._stmt.bind.mockReturnValue(dbLedger._stmt);
  dbLedger._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  dbLedger.batch.mockResolvedValue([]);
});

describe("confirmPair — cache bust", () => {
  it("busts the transaction-derived caches after confirming", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce({
      id: PAIR_ID, outflow_txn_id: "out-1", inflow_txn_id: "in-1",
    });
    const res = await confirmPair(PAIR_ID, USER_ID, XFER_CAT, env);
    expect(res).toEqual({ outflow_txn_id: "out-1", inflow_txn_id: "in-1" });
    expect(dbLedger.batch).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_ID, env);
  });

  it("does NOT bust when the pair is missing/already handled (no write happened)", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce(null);
    const res = await confirmPair(PAIR_ID, USER_ID, XFER_CAT, env);
    expect(res).toBeNull();
    expect(dbLedger.batch).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
  });
});

describe("unlinkPair — cache bust", () => {
  it("busts the transaction-derived caches after unlinking", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce({
      id: PAIR_ID, outflow_txn_id: "out-1", inflow_txn_id: "in-1",
    });
    const res = await unlinkPair(PAIR_ID, USER_ID, env);
    expect(res).toEqual({ outflow_txn_id: "out-1", inflow_txn_id: "in-1" });
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_ID, env);
  });

  it("does NOT bust when the pair is not found", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce(null);
    expect(await unlinkPair(PAIR_ID, USER_ID, env)).toBeNull();
    expect(mockInvalidate).not.toHaveBeenCalled();
  });
});

describe("markAsTransferManual — cache bust", () => {
  it("busts the transaction-derived caches after tagging the txn", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce({ id: TXN_ID, amount_cents: 5000 });
    const pairId = await markAsTransferManual(TXN_ID, USER_ID, XFER_CAT, env);
    expect(pairId).toMatch(/^[0-9a-f-]{36}$/);
    expect(dbLedger.batch).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_ID, env);
  });

  it("does NOT bust when the transaction is not found", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce(null);
    expect(await markAsTransferManual(TXN_ID, USER_ID, XFER_CAT, env)).toBeNull();
    expect(mockInvalidate).not.toHaveBeenCalled();
  });
});

describe("rejectPair — no bust (transfer_pairs-only write)", () => {
  it("never touches the transaction-derived caches", async () => {
    dbLedger._stmt.first.mockResolvedValueOnce({
      id: PAIR_ID, outflow_txn_id: "out-1", inflow_txn_id: "in-1",
    });
    const res = await rejectPair(PAIR_ID, USER_ID, env);
    expect(res).toEqual({ outflow_txn_id: "out-1", inflow_txn_id: "in-1" });
    expect(mockInvalidate).not.toHaveBeenCalled();
  });
});
