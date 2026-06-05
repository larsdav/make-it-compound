/**
 * Tests for lib/mutations/goals.ts
 *
 * dbApplyRoundupToGoal — batch: inserts contribution + updates goal; math + status
 * dbCreateGoal         — INSERT; returns UUID
 * dbUpdateGoal         — UPDATE scoped to whereClause; returns changes
 * dbDeleteGoal         — DELETE scoped to whereClause; returns changes
 */

import {
  dbApplyRoundupToGoal,
  dbCreateGoal,
  dbUpdateGoal,
  dbDeleteGoal,
} from "@/lib/mutations/goals";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GOAL_ID = "gggggggg-gggg-4ggg-8ggg-gggggggggg01";

function makeDb() {
  const db = mockD1Database();
  db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  db.batch.mockResolvedValue([{ success: true }, { success: true }]);
  return db;
}

// ── dbApplyRoundupToGoal ──────────────────────────────────────────────────────

describe("dbApplyRoundupToGoal", () => {
  it("returns completed=false and correct newTotal when still below target", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 100000, current_amount_cents: 50000 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, 5000);
    expect(result.completed).toBe(false);
    expect(result.newTotal).toBe(55000);
  });

  it("returns completed=true when contribution reaches the target", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 100000, current_amount_cents: 98000 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, 5000);
    expect(result.completed).toBe(true);
    expect(result.newTotal).toBe(100000); // capped at target
  });

  it("caps newTotal at target_amount_cents (no over-funding)", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 10000, current_amount_cents: 9000 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, 5000);
    expect(result.newTotal).toBe(10000); // not 14000
  });

  it("floors newTotal at 0 (negative contributions cannot go below zero)", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 10000, current_amount_cents: 100 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, -500);
    expect(result.newTotal).toBe(0);
    expect(result.completed).toBe(false);
  });

  it("executes a batch with exactly 2 statements (contribution INSERT + goal UPDATE)", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 100000, current_amount_cents: 10000 };
    await dbApplyRoundupToGoal(db as never, USER_A, goal, 1000);
    expect(db.batch).toHaveBeenCalledTimes(1);
    const [stmts] = (db.batch as jest.Mock).mock.calls[0]!;
    expect((stmts as unknown[]).length).toBe(2);
  });

  it("sets status='completed' in the UPDATE when goal is reached", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 5000, current_amount_cents: 4000 };
    await dbApplyRoundupToGoal(db as never, USER_A, goal, 1000);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("completed");
  });

  it("sets status='active' in the UPDATE when goal is not yet reached", async () => {
    const db = makeDb();
    const goal = { id: GOAL_ID, household_id: null, target_amount_cents: 50000, current_amount_cents: 1000 };
    await dbApplyRoundupToGoal(db as never, USER_A, goal, 1000);
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("active");
  });
});

// ── dbCreateGoal ──────────────────────────────────────────────────────────────

describe("dbCreateGoal", () => {
  it("returns a valid UUID string", async () => {
    const db = makeDb();
    const id = await dbCreateGoal(db as never, USER_A, null, {
      name: "Emergency Fund", type: "emergency_fund",
      targetAmountCents: 1000000, currentAmountCents: 0,
      targetDate: null, accountId: null,
    });
    expect(typeof id).toBe("string");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("issues an INSERT INTO goals statement", async () => {
    const db = makeDb();
    await dbCreateGoal(db as never, USER_A, null, {
      name: "Vacation", type: "savings",
      targetAmountCents: 500000, currentAmountCents: 0,
      targetDate: "2027-06-01", accountId: null,
    });
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO goals"));
  });

  it("binds userId, householdId, name, type, targetAmountCents", async () => {
    const db = makeDb();
    await dbCreateGoal(db as never, USER_A, "hh-123", {
      name: "House Down Payment", type: "savings",
      targetAmountCents: 5000000, currentAmountCents: 0,
      targetDate: null, accountId: null,
    });
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(USER_A);
    expect(args).toContain("hh-123");
    expect(args).toContain("House Down Payment");
    expect(args).toContain("savings");
    expect(args).toContain(5000000);
  });

  it("binds null for householdId when not in a household", async () => {
    const db = makeDb();
    await dbCreateGoal(db as never, USER_A, null, {
      name: "Goal", type: "savings", targetAmountCents: 1000, currentAmountCents: 0, targetDate: null, accountId: null,
    });
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(null);
  });
});

// ── dbUpdateGoal ──────────────────────────────────────────────────────────────

describe("dbUpdateGoal", () => {
  it("returns the number of rows changed", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const n = await dbUpdateGoal(db as never, GOAL_ID, "user_id = ?", [USER_A], {
      name: "Updated", type: "savings", targetAmountCents: 200000, currentAmountCents: 50000,
      targetDate: "2027-01-01", accountId: null,
    });
    expect(n).toBe(1);
  });

  it("returns 0 when the goal does not belong to the user (cross-user attempt)", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const n = await dbUpdateGoal(db as never, GOAL_ID, "user_id = ?", ["other-user"], {
      name: "X", type: "savings", targetAmountCents: 1000, currentAmountCents: 0,
      targetDate: null, accountId: null,
    });
    expect(n).toBe(0);
  });

  it("issues an UPDATE goals statement", async () => {
    const db = makeDb();
    await dbUpdateGoal(db as never, GOAL_ID, "user_id = ?", [USER_A], {
      name: "X", type: "savings", targetAmountCents: 1000, currentAmountCents: 0,
      targetDate: null, accountId: null,
    });
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("UPDATE goals"));
  });
});

// ── dbDeleteGoal ──────────────────────────────────────────────────────────────

describe("dbDeleteGoal", () => {
  it("returns 1 when the goal is deleted", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const n = await dbDeleteGoal(db as never, GOAL_ID, "user_id = ?", [USER_A]);
    expect(n).toBe(1);
  });

  it("returns 0 when the goal is not found (wrong user)", async () => {
    const db = makeDb();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const n = await dbDeleteGoal(db as never, GOAL_ID, "user_id = ?", ["wrong"]);
    expect(n).toBe(0);
  });

  it("issues a DELETE FROM goals statement scoped by the WHERE clause", async () => {
    const db = makeDb();
    await dbDeleteGoal(db as never, GOAL_ID, "user_id = ?", [USER_A]);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM goals"));
    const args = (db._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(GOAL_ID);
    expect(args).toContain(USER_A);
  });
});
