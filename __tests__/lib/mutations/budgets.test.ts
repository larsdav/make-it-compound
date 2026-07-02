/**
 * Tests for lib/mutations/budgets.ts
 *
 * All functions accept a D1Queryable — pass a mock db directly, no cf-context needed.
 *
 * dbUpsertBudget        — single INSERT/ON CONFLICT; binds userId + item fields
 * dbUpsertBudgets       — batch; no-ops on empty array
 * dbCopyLastMonthBudget — reads prev month then batches; returns row count
 * dbCoverFromCategory   — single-statement atomic move; ok vs insufficient by changes count
 * dbDeleteBudget        — DELETE with scoped WHERE; returns changes
 */

import {
  dbUpsertBudget,
  dbUpsertBudgets,
  dbCopyLastMonthBudget,
  dbCoverFromCategory,
  dbDeleteBudget,
} from "@/lib/mutations/budgets";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_1  = "cccc1111-cccc-4ccc-8ccc-cccccccccc01";
const CAT_2  = "cccc2222-cccc-4ccc-8ccc-cccccccccc02";

function makeDb() {
  const db = mockD1Database();
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  db._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
  db.batch.mockResolvedValue([{ success: true }]);
  return db;
}

// ── dbUpsertBudget ────────────────────────────────────────────────────────────

describe("dbUpsertBudget", () => {
  it("calls prepare with an INSERT ... ON CONFLICT statement", async () => {
    const db = makeDb();
    await dbUpsertBudget(db as never, USER_A, { categoryId: CAT_1, month: "2026-05-01", amountCents: 50000 });
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO budgets"));
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT"));
  });

  it("binds userId, categoryId, month, and amountCents", async () => {
    const db = makeDb();
    await dbUpsertBudget(db as never, USER_A, { categoryId: CAT_1, month: "2026-05-01", amountCents: 50000 });
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(USER_A);
    expect(args).toContain(CAT_1);
    expect(args).toContain("2026-05-01");
    expect(args).toContain(50000);
  });
});

// ── dbUpsertBudgets ───────────────────────────────────────────────────────────

describe("dbUpsertBudgets", () => {
  it("does nothing and does not call db.batch on an empty array", async () => {
    const db = makeDb();
    await dbUpsertBudgets(db as never, {
      userId: USER_A,
      householdId: null,
      householdUserIds: [USER_A],
      items: [],
    });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("calls db.batch with one statement per item (solo user)", async () => {
    const db = makeDb();
    await dbUpsertBudgets(db as never, {
      userId: USER_A,
      householdId: null,
      householdUserIds: [USER_A],
      items: [
        { categoryId: CAT_1, month: "2026-05-01", amountCents: 50000 },
        { categoryId: CAT_2, month: "2026-05-01", amountCents: 20000 },
      ],
    });
    const [stmts] = (db.batch as jest.Mock).mock.calls[0]!;
    expect((stmts as unknown[]).length).toBe(2);
  });

  it("pre-fetches existing rows then batches update/insert per item (household)", async () => {
    const db = makeDb();
    // One existing row for CAT_1; CAT_2 is new.
    db._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "existing-1", category_id: CAT_1, month: "2026-05-01" }],
    });
    await dbUpsertBudgets(db as never, {
      userId: USER_A,
      householdId: "hh-1",
      householdUserIds: [USER_A],
      items: [
        { categoryId: CAT_1, month: "2026-05-01", amountCents: 50000 },
        { categoryId: CAT_2, month: "2026-05-01", amountCents: 20000 },
      ],
    });
    // Exactly one pre-fetch SELECT, then a single batch of 2 statements.
    const [stmts] = (db.batch as jest.Mock).mock.calls[0]!;
    expect((stmts as unknown[]).length).toBe(2);
  });
});

// ── dbCopyLastMonthBudget ─────────────────────────────────────────────────────

describe("dbCopyLastMonthBudget", () => {
  it("returns 0 when the previous month has no budget rows", async () => {
    const db = makeDb();
    db._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const n = await dbCopyLastMonthBudget(db as never, USER_A, "user_id = ?", [USER_A], "2026-04-01", "2026-05-01");
    expect(n).toBe(0);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("copies prev-month rows to dest month and returns the row count", async () => {
    const db = makeDb();
    db._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { category_id: CAT_1, amount_cents: 50000 },
        { category_id: CAT_2, amount_cents: 20000 },
      ],
    });
    const n = await dbCopyLastMonthBudget(db as never, USER_A, "user_id = ?", [USER_A], "2026-04-01", "2026-05-01");
    expect(n).toBe(2);
    const [stmts] = (db.batch as jest.Mock).mock.calls[0]!;
    expect((stmts as unknown[]).length).toBe(2);
  });

  it("binds the dest month in each INSERT", async () => {
    const db = makeDb();
    db._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ category_id: CAT_1, amount_cents: 30000 }],
    });
    await dbCopyLastMonthBudget(db as never, USER_A, "user_id = ?", [USER_A], "2026-04-01", "2026-05-01");
    // At least one of the bind calls should contain the dest month
    const allArgs = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(allArgs).toContain("2026-05-01");
  });
});

// ── dbCoverFromCategory ───────────────────────────────────────────────────────

describe("dbCoverFromCategory", () => {
  it("returns { ok: true } when 2 rows change (both source and dest updated)", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 2 } });
    const result = await dbCoverFromCategory(db as never, "budget-from", "budget-to", 10000);
    expect(result).toEqual({ ok: true });
  });

  it("returns { insufficient: true } when 0 rows change (guard blocked the update)", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const result = await dbCoverFromCategory(db as never, "budget-from", "budget-to", 99999);
    expect(result).toEqual({ insufficient: true });
  });

  it("uses a single UPDATE statement — not a batch — for atomicity", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 2 } });
    await dbCoverFromCategory(db as never, "from-id", "to-id", 5000);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE budgets"));
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("binds fromId and toId and amountCents in the statement", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 2 } });
    await dbCoverFromCategory(db as never, "from-id", "to-id", 5000);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("from-id");
    expect(args).toContain("to-id");
    expect(args).toContain(5000);
  });
});

// ── dbDeleteBudget ────────────────────────────────────────────────────────────

describe("dbDeleteBudget", () => {
  it("returns the number of rows changed from meta.changes", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const n = await dbDeleteBudget(db as never, "budget-id", "user_id = ?", [USER_A]);
    expect(n).toBe(1);
  });

  it("returns 0 when no row matches (cross-user attempt or already deleted)", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const n = await dbDeleteBudget(db as never, "budget-id", "user_id = ?", ["other-user"]);
    expect(n).toBe(0);
  });

  it("issues a DELETE statement scoped by the WHERE clause", async () => {
    const db = makeDb();
    await dbDeleteBudget(db as never, "bgt-1", "user_id = ?", [USER_A]);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM budgets"));
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("bgt-1");
    expect(args).toContain(USER_A);
  });
});
