/**
 * Tests for lib/mutations/categories.ts
 *
 * dbUpdateCategory — UPDATE name/icon/color/is_income/kind/flow_role scoped to user or household
 * dbArchiveCategory — UPDATE is_archived flag
 */

import { dbUpdateCategory, dbArchiveCategory } from "@/lib/mutations/categories";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A    = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HH_ID     = "hhhhhhhh-hhhh-4hhh-8hhh-hhhhhhhhhhhh";
const CAT_ID    = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

const CAT_DATA = {
  name: "Groceries", icon: "🛒", color: "#4CAF50",
  isIncome: 0 as const, kind: "expense", flowRole: null,
};

function makeDb(changes = 1) {
  const db = mockD1Database();
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes } });
  return db;
}

// ── dbUpdateCategory ──────────────────────────────────────────────────────────

describe("dbUpdateCategory", () => {
  it("returns the number of rows changed", async () => {
    const db = makeDb(1);
    expect(await dbUpdateCategory(db as never, USER_A, null, CAT_ID, CAT_DATA)).toBe(1);
  });

  it("returns 0 when no row matches (cross-user attempt)", async () => {
    const db = makeDb(0);
    expect(await dbUpdateCategory(db as never, "other-user", null, CAT_ID, CAT_DATA)).toBe(0);
  });

  it("issues an UPDATE categories statement", async () => {
    const db = makeDb();
    await dbUpdateCategory(db as never, USER_A, null, CAT_ID, CAT_DATA);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE categories"));
  });

  it("binds all data fields including userId and categoryId", async () => {
    const db = makeDb();
    await dbUpdateCategory(db as never, USER_A, null, CAT_ID, CAT_DATA);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("Groceries");
    expect(args).toContain("🛒");
    expect(args).toContain("#4CAF50");
    expect(args).toContain(0);        // isIncome
    expect(args).toContain("expense"); // kind
    expect(args).toContain(null);      // flowRole
    expect(args).toContain(CAT_ID);
    expect(args).toContain(USER_A);
  });

  it("binds householdId when provided (household-shared category)", async () => {
    const db = makeDb();
    await dbUpdateCategory(db as never, USER_A, HH_ID, CAT_ID, CAT_DATA);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(HH_ID);
  });

  it("binds null householdId when not in a household", async () => {
    const db = makeDb();
    await dbUpdateCategory(db as never, USER_A, null, CAT_ID, CAT_DATA);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(null);
  });

  it("includes household_id scope in the WHERE clause SQL", async () => {
    const db = makeDb();
    await dbUpdateCategory(db as never, USER_A, HH_ID, CAT_ID, CAT_DATA);
    expect(db.prepare).toHaveBeenCalledWith(
      expect.stringContaining("household_id"),
    );
  });
});

// ── dbArchiveCategory ─────────────────────────────────────────────────────────

describe("dbArchiveCategory", () => {
  it("returns the number of rows changed", async () => {
    const db = makeDb(1);
    expect(await dbArchiveCategory(db as never, USER_A, null, CAT_ID, true)).toBe(1);
  });

  it("returns 0 when no matching row (already archived or wrong user)", async () => {
    const db = makeDb(0);
    expect(await dbArchiveCategory(db as never, USER_A, null, CAT_ID, true)).toBe(0);
  });

  it("binds 1 for archive=true", async () => {
    const db = makeDb();
    await dbArchiveCategory(db as never, USER_A, null, CAT_ID, true);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args[0]).toBe(1);
  });

  it("binds 0 for archive=false (unarchive)", async () => {
    const db = makeDb();
    await dbArchiveCategory(db as never, USER_A, null, CAT_ID, false);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args[0]).toBe(0);
  });

  it("issues an UPDATE categories SET is_archived statement", async () => {
    const db = makeDb();
    await dbArchiveCategory(db as never, USER_A, null, CAT_ID, true);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("is_archived"));
  });

  it("binds categoryId and userId", async () => {
    const db = makeDb();
    await dbArchiveCategory(db as never, USER_A, HH_ID, CAT_ID, true);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(CAT_ID);
    expect(args).toContain(USER_A);
    expect(args).toContain(HH_ID);
  });
});
