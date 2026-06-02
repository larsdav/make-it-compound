/**
 * Tests for `pairPlaidTaggedTransfers` query construction.
 *
 * Two contracts being defended:
 *
 *   1. The query accepts an ARRAY of category ids and emits `IN (?,?)`
 *      bindings — needed so a single pass auto-confirms BOTH account-to-
 *      account transfers (kind='transfer', accountTransferId) and credit-
 *      card payments (kind='transfer', ccPaymentId). Before the fix, only
 *      account transfers were eligible and CC-payment pairs fell to the
 *      heuristic pass as 'suggested'.
 *
 *   2. Pending transactions are excluded — Plaid can drop a pending row
 *      when an authorization doesn't post, which would orphan its paired
 *      leg if pairing had already confirmed.
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const dbLedger = mockD1Database();
// Default: no candidate rows, so pairing is a no-op and we can inspect the SQL.
dbLedger._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

const env = { DB_LEDGER: dbLedger } as unknown as Parameters<
  typeof import("@/lib/transfers/pairing").pairPlaidTaggedTransfers
>[2];

import { pairPlaidTaggedTransfers } from "@/lib/transfers/pairing";

beforeEach(() => {
  dbLedger.prepare.mockClear();
  dbLedger._stmt.bind.mockClear();
});

describe("pairPlaidTaggedTransfers — SQL construction", () => {
  it("accepts a single category id (back-compat)", async () => {
    await pairPlaidTaggedTransfers("user-1", "acct-xfer-id", env);

    const sql = dbLedger.prepare.mock.calls[0]![0] as string;
    expect(sql).toMatch(/category_id IN \(\?\)/);
    // First bind = userId, second = category id, third = since date.
    const binds = dbLedger._stmt.bind.mock.calls[0]!;
    expect(binds[0]).toBe("user-1");
    expect(binds[1]).toBe("acct-xfer-id");
  });

  it("accepts an array of category ids → IN (?,?) — both transfer + cc-payment pair in one pass", async () => {
    await pairPlaidTaggedTransfers(
      "user-1",
      ["acct-xfer-id", "cc-pay-id"],
      env,
    );

    const sql = dbLedger.prepare.mock.calls[0]![0] as string;
    expect(sql).toMatch(/category_id IN \(\?,\?\)/);
    const binds = dbLedger._stmt.bind.mock.calls[0]!;
    expect(binds[0]).toBe("user-1");
    expect(binds[1]).toBe("acct-xfer-id");
    expect(binds[2]).toBe("cc-pay-id");
  });

  it("excludes pending transactions (Plaid can drop pending rows — never pair them)", async () => {
    await pairPlaidTaggedTransfers(
      "user-1",
      ["acct-xfer-id", "cc-pay-id"],
      env,
    );
    const sql = dbLedger.prepare.mock.calls[0]![0] as string;
    expect(sql).toMatch(/t\.pending = 0/);
  });

  it("returns { recorded: 0 } when the id array is empty (defensive — no SQL fired)", async () => {
    const result = await pairPlaidTaggedTransfers("user-1", [], env);
    expect(result).toEqual({ recorded: 0 });
    expect(dbLedger.prepare).not.toHaveBeenCalled();
  });
});
