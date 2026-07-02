/**
 * Tests for lib/mutations/transactions.ts
 *
 * dbBulkCategorize            — UPDATE many; no-op on empty list
 * dbBulkDelete                — DELETE many; no-op on empty list
 * dbBulkSetExcludedFromRate   — UPDATE excluded_from_rate; spend rows only
 *
 * The old single-row helpers (dbUpdateTransactionCategory /
 * dbUpdateTransactionNote / dbCreateTransaction / dbDeleteTransaction /
 * dbSetTransactionExcludedFromRate) were deleted 2026-07-01 — dead code
 * whose bare `user_id = ?` scoping was a household-regression trap.
 */

import {
  dbBulkCategorize,
  dbBulkDelete,
  dbBulkSetExcludedFromRate,
} from "@/lib/mutations/transactions";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

function makeDb(changes = 1) {
  const db = mockD1Database();
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes } });
  return db;
}

// ── dbBulkCategorize ──────────────────────────────────────────────────────────

describe("dbBulkCategorize", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    await dbBulkCategorize(db as never, USER_A, [], CAT_ID, "user_id = ?", [USER_A]);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("issues an UPDATE for multiple ids", async () => {
    const db = makeDb();
    await dbBulkCategorize(db as never, USER_A, ["tx-1", "tx-2"], CAT_ID, "user_id = ?", [USER_A]);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE transactions"));
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("tx-1");
    expect(args).toContain("tx-2");
    expect(args).toContain(CAT_ID);
  });
});

// ── dbBulkDelete ──────────────────────────────────────────────────────────────

describe("dbBulkDelete", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    await dbBulkDelete(db as never, USER_A, []);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("issues a DELETE for multiple ids with is_manual guard", async () => {
    const db = makeDb();
    await dbBulkDelete(db as never, USER_A, ["tx-1", "tx-2"]);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM transactions"));
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("is_manual = 1"));
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("tx-1");
    expect(args).toContain(USER_A);
  });
});

// ── dbBulkSetExcludedFromRate ─────────────────────────────────────────────────

describe("dbBulkSetExcludedFromRate", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    const changed = await dbBulkSetExcludedFromRate(db as never, USER_A, [], true, "user_id = ?", [USER_A]);
    expect(changed).toBe(0);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("only touches spend rows (amount_cents > 0) and returns rows changed", async () => {
    const db = makeDb(2);
    const changed = await dbBulkSetExcludedFromRate(
      db as never, USER_A, ["tx-1", "tx-2"], true, "user_id = ?", [USER_A],
    );
    expect(changed).toBe(2);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("amount_cents > 0"));
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(1);
    expect(args).toContain("tx-1");
  });

  it("binds 0 when clearing the flag", async () => {
    const db = makeDb();
    await dbBulkSetExcludedFromRate(db as never, USER_A, ["tx-1"], false, "user_id = ?", [USER_A]);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(0);
  });
});
