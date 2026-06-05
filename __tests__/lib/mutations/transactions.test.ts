/**
 * Tests for lib/mutations/transactions.ts
 *
 * dbUpdateTransactionCategory — UPDATE with confidence + source stamping
 * dbUpdateTransactionNote     — UPDATE notes, empty→null
 * dbCreateTransaction         — INSERT manual tx; returns UUID
 * dbDeleteTransaction         — DELETE with is_manual guard
 * dbBulkCategorize            — UPDATE many; no-op on empty list
 * dbBulkDelete                — DELETE many; no-op on empty list
 * dbSetTransactionExcludedFromRate — UPDATE excluded_from_rate flag
 */

import {
  dbUpdateTransactionCategory,
  dbUpdateTransactionNote,
  dbCreateTransaction,
  dbDeleteTransaction,
  dbBulkCategorize,
  dbBulkDelete,
  dbSetTransactionExcludedFromRate,
} from "@/lib/mutations/transactions";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TX_ID  = "tttttttt-tttt-4ttt-8ttt-tttttttttt01";
const CAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

function makeDb(changes = 1) {
  const db = mockD1Database();
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes } });
  return db;
}

// ── dbUpdateTransactionCategory ───────────────────────────────────────────────

describe("dbUpdateTransactionCategory", () => {
  it("returns the number of changed rows", async () => {
    const db = makeDb(1);
    expect(await dbUpdateTransactionCategory(db as never, USER_A, TX_ID, CAT_ID)).toBe(1);
  });

  it("returns 0 when the transaction does not belong to the user", async () => {
    const db = makeDb(0);
    expect(await dbUpdateTransactionCategory(db as never, USER_A, TX_ID, CAT_ID)).toBe(0);
  });

  it("issues an UPDATE transactions statement", async () => {
    const db = makeDb();
    await dbUpdateTransactionCategory(db as never, USER_A, TX_ID, CAT_ID);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE transactions"));
  });

  it("binds categoryId, transactionId, and userId", async () => {
    const db = makeDb();
    await dbUpdateTransactionCategory(db as never, USER_A, TX_ID, CAT_ID);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(CAT_ID);
    expect(args).toContain(TX_ID);
    expect(args).toContain(USER_A);
  });

  it("binds null categoryId when clearing the category", async () => {
    const db = makeDb();
    await dbUpdateTransactionCategory(db as never, USER_A, TX_ID, null);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(null);
  });
});

// ── dbUpdateTransactionNote ───────────────────────────────────────────────────

describe("dbUpdateTransactionNote", () => {
  it("returns the number of rows changed", async () => {
    const db = makeDb(1);
    expect(await dbUpdateTransactionNote(db as never, USER_A, TX_ID, "a note")).toBe(1);
  });

  it("binds the note text", async () => {
    const db = makeDb();
    await dbUpdateTransactionNote(db as never, USER_A, TX_ID, "grocery run");
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("grocery run");
  });

  it("binds null when note is an empty string", async () => {
    const db = makeDb();
    await dbUpdateTransactionNote(db as never, USER_A, TX_ID, "");
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(null);
  });
});

// ── dbCreateTransaction ───────────────────────────────────────────────────────

describe("dbCreateTransaction", () => {
  const data = {
    date: "2026-05-15", name: "Manual lunch", amountCents: 1200,
    categoryId: CAT_ID, accountId: "acct-1", notes: null,
  };

  it("returns a UUID string", async () => {
    const db = makeDb();
    const id = await dbCreateTransaction(db as never, USER_A, data);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("issues an INSERT INTO transactions statement", async () => {
    const db = makeDb();
    await dbCreateTransaction(db as never, USER_A, data);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO transactions"));
  });

  it("uses the provided id when specified", async () => {
    const db = makeDb();
    const id = await dbCreateTransaction(db as never, USER_A, { ...data, id: "custom-uuid" });
    expect(id).toBe("custom-uuid");
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("custom-uuid");
  });

  it("binds userId, date, name, amountCents, categoryId, accountId", async () => {
    const db = makeDb();
    await dbCreateTransaction(db as never, USER_A, data);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(USER_A);
    expect(args).toContain("2026-05-15");
    expect(args).toContain("Manual lunch");
    expect(args).toContain(1200);
    expect(args).toContain(CAT_ID);
    expect(args).toContain("acct-1");
  });
});

// ── dbDeleteTransaction ───────────────────────────────────────────────────────

describe("dbDeleteTransaction", () => {
  it("returns 1 when a manual transaction is deleted", async () => {
    const db = makeDb(1);
    expect(await dbDeleteTransaction(db as never, USER_A, TX_ID)).toBe(1);
  });

  it("returns 0 when the transaction doesn't exist or is not manual", async () => {
    const db = makeDb(0);
    expect(await dbDeleteTransaction(db as never, USER_A, TX_ID)).toBe(0);
  });

  it("includes is_manual = 1 in the DELETE statement", async () => {
    const db = makeDb();
    await dbDeleteTransaction(db as never, USER_A, TX_ID);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("is_manual = 1"));
  });
});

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

// ── dbSetTransactionExcludedFromRate ──────────────────────────────────────────

describe("dbSetTransactionExcludedFromRate", () => {
  it("returns number of rows changed", async () => {
    const db = makeDb(1);
    expect(await dbSetTransactionExcludedFromRate(db as never, USER_A, TX_ID, true)).toBe(1);
  });

  it("binds 1 when excluding the transaction", async () => {
    const db = makeDb();
    await dbSetTransactionExcludedFromRate(db as never, USER_A, TX_ID, true);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(1);
  });

  it("binds 0 when unexcluding the transaction", async () => {
    const db = makeDb();
    await dbSetTransactionExcludedFromRate(db as never, USER_A, TX_ID, false);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(0);
  });
});
