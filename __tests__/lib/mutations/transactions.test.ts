/**
 * Tests for lib/mutations/transactions.ts
 *
 * dbBulkCategorize            — UPDATE many; no-op on empty list; chunks + batches
 * dbBulkDelete                — DELETE many; no-op on empty list; chunks + batches
 * dbBulkSetExcludedFromRate   — UPDATE excluded_from_rate; spend rows only; chunks + batches
 *
 * The old single-row helpers (dbUpdateTransactionCategory /
 * dbUpdateTransactionNote / dbCreateTransaction / dbDeleteTransaction /
 * dbSetTransactionExcludedFromRate) were deleted 2026-07-01 — dead code
 * whose bare `user_id = ?` scoping was a household-regression trap.
 *
 * Chunking (2026-07-10): D1's real per-statement bound-parameter cap is
 * ~100, not SQLite's generic ~999. A bulk selection above ~95-99 ids used
 * to throw "too many SQL variables" — these helpers now chunk the id list
 * at ≤90 minus the non-id bind count and run every chunk in a single
 * db.batch() call, summing meta.changes across the batch results where a
 * count is returned.
 */

import {
  dbBulkCategorize,
  dbBulkDelete,
  dbBulkSetExcludedFromRate,
} from "@/lib/mutations/transactions";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

function makeDb() {
  const db = mockD1Database();
  // batch() resolves with one D1Result per statement it was given —
  // default every statement to 1 changed row so tests can assert sums.
  db.batch.mockImplementation((statements: unknown[]) =>
    Promise.resolve(statements.map(() => ({ success: true, meta: { changes: 1 } }))),
  );
  return db;
}

function idList(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `tx-${i}`);
}

/** Every bind() call's arg count — one entry per prepared statement built. */
function bindArgCounts(db: ReturnType<typeof mockD1Database>): number[] {
  return (db._stmt.bind as jest.Mock).mock.calls.map((args: unknown[]) => args.length);
}

// ── dbBulkCategorize ──────────────────────────────────────────────────────────

describe("dbBulkCategorize", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    await dbBulkCategorize(db as never, USER_A, [], CAT_ID, "user_id = ?", [USER_A]);
    expect(db.prepare).not.toHaveBeenCalled();
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("issues an UPDATE for multiple ids in a single chunk via batch()", async () => {
    const db = makeDb();
    await dbBulkCategorize(db as never, USER_A, ["tx-1", "tx-2"], CAT_ID, "user_id = ?", [USER_A]);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE transactions"));
    expect(db.batch).toHaveBeenCalledTimes(1);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("tx-1");
    expect(args).toContain("tx-2");
    expect(args).toContain(CAT_ID);
  });

  it("chunks a 250-id list so no single statement exceeds D1's bound-parameter cap", async () => {
    const db = makeDb();
    const ids = idList(250);
    await dbBulkCategorize(db as never, USER_A, ids, CAT_ID, "user_id = ?", [USER_A]);

    // Exactly one batch() round trip carrying every chunk's statement.
    expect(db.batch).toHaveBeenCalledTimes(1);
    const statements = (db.batch as jest.Mock).mock.calls[0][0] as unknown[];
    expect(statements.length).toBeGreaterThan(1); // proves chunking actually happened

    // Every individual prepared statement stays comfortably under D1's real
    // ~100 bound-parameter-per-statement cap (3 categoryId binds + chunk +
    // the 1 scope bind here).
    for (const count of bindArgCounts(db)) {
      expect(count).toBeLessThanOrEqual(94);
    }

    // Every id was bound exactly once across the chunks — none dropped.
    const allBoundIds = (db._stmt.bind as jest.Mock).mock.calls
      .flat()
      .filter((v: unknown) => typeof v === "string" && v.startsWith("tx-"));
    expect(new Set(allBoundIds).size).toBe(250);
  });
});

// ── dbBulkDelete ──────────────────────────────────────────────────────────────

describe("dbBulkDelete", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    await dbBulkDelete(db as never, USER_A, []);
    expect(db.prepare).not.toHaveBeenCalled();
    expect(db.batch).not.toHaveBeenCalled();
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

  it("chunks a 200-id list across multiple statements in one batch() call", async () => {
    const db = makeDb();
    const ids = idList(200);
    await dbBulkDelete(db as never, USER_A, ids);

    expect(db.batch).toHaveBeenCalledTimes(1);
    const statements = (db.batch as jest.Mock).mock.calls[0][0] as unknown[];
    expect(statements.length).toBeGreaterThan(1);

    for (const count of bindArgCounts(db)) {
      expect(count).toBeLessThanOrEqual(90);
    }
    const allBoundIds = (db._stmt.bind as jest.Mock).mock.calls
      .flat()
      .filter((v: unknown) => typeof v === "string" && v.startsWith("tx-"));
    expect(new Set(allBoundIds).size).toBe(200);
  });
});

// ── dbBulkSetExcludedFromRate ─────────────────────────────────────────────────

describe("dbBulkSetExcludedFromRate", () => {
  it("does nothing when ids list is empty", async () => {
    const db = makeDb();
    const changed = await dbBulkSetExcludedFromRate(db as never, USER_A, [], true, "user_id = ?", [USER_A]);
    expect(changed).toBe(0);
    expect(db.prepare).not.toHaveBeenCalled();
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("only touches spend rows (amount_cents > 0) and returns rows changed", async () => {
    const db = makeDb();
    db.batch.mockResolvedValue([{ success: true, meta: { changes: 2 } }]);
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

  it("sums meta.changes across chunks for a >100-id list (not just the last chunk's)", async () => {
    const db = makeDb();
    const ids = idList(180);
    // Each statement in the batch reports its own changes count — verify the
    // helper SUMS across all of them rather than returning only one chunk's.
    db.batch.mockImplementation((statements: unknown[]) =>
      Promise.resolve(statements.map((_s, i) => ({ success: true, meta: { changes: i === 0 ? 89 : 91 } }))),
    );

    const changed = await dbBulkSetExcludedFromRate(
      db as never, USER_A, ids, true, "user_id = ?", [USER_A],
    );

    const statements = (db.batch as jest.Mock).mock.calls[0][0] as unknown[];
    expect(statements.length).toBeGreaterThan(1);
    expect(changed).toBe(89 + 91 * (statements.length - 1));

    for (const count of bindArgCounts(db)) {
      expect(count).toBeLessThanOrEqual(92);
    }
  });
});
