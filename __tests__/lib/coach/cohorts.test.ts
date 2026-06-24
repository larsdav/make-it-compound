/**
 * Tests for lib/coach/cohorts.ts.
 *
 *   • Each cohort isolates the coach's own clients first.
 *   • Inactive cohorts compute the inactive-days signal correctly.
 *   • no_budget_this_month inverts the budgets set (clients WITHOUT a
 *     row for the current month).
 *   • goal_at_risk dedups multiple matching goals per client.
 *   • Empty input handled gracefully.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { computeCohort } from "@/lib/coach/cohorts";

interface SqlMatcher { all: () => Promise<{ results: unknown[] }> }
type SqlResponder = (sql: string) => SqlMatcher | null;

function setupSqlRouter(responses: SqlResponder[]) {
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    for (const r of responses) {
      const m = r(sql);
      if (m) {
        stmt.all.mockImplementationOnce(m.all);
        break;
      }
    }
    return stmt;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("computeCohort", () => {
  it("returns an empty array when the coach has no clients", async () => {
    setupSqlRouter([
      (sql) => sql.includes("FROM coach_connections")
        ? { all: async () => ({ results: [] }) }
        : null,
    ]);
    const r = await computeCohort("c-1", "inactive_14d");
    expect(r).toEqual([]);
  });

  it("inactive_14d derives day count from last_active_at", async () => {
    const twentyDaysAgo = new Date(Date.now() - 20 * 86_400_000).toISOString();
    setupSqlRouter([
      (sql) => sql.includes("FROM coach_connections")
        ? { all: async () => ({ results: [
            { customer_id: "u1", full_name: "Pat" },
            { customer_id: "u2", full_name: "Sam" },
          ] }) }
        : null,
      (sql) => sql.includes("FROM profiles") && sql.includes("last_active_at")
        ? { all: async () => ({ results: [
            { id: "u1", last_active_at: twentyDaysAgo },
            { id: "u2", last_active_at: null },
          ] }) }
        : null,
    ]);
    const r = await computeCohort("c-1", "inactive_14d");
    expect(r).toHaveLength(2);
    expect(r[0]!.signal).toMatch(/Hasn't opened.*\d+ days/);
    expect(r[1]!.signal).toMatch(/never opened/i);
  });

  it("needs_reauth surfaces clients with broken Plaid items", async () => {
    setupSqlRouter([
      (sql) => sql.includes("FROM coach_connections")
        ? { all: async () => ({ results: [{ customer_id: "u1", full_name: "Pat" }] }) }
        : null,
      (sql) => sql.includes("FROM plaid_items") && sql.includes("needs_reauth")
        ? { all: async () => ({ results: [{ user_id: "u1" }] }) }
        : null,
    ]);
    const r = await computeCohort("c-1", "needs_reauth");
    expect(r).toEqual([
      { clientId: "u1", fullName: "Pat", signal: expect.stringMatching(/re-authentication/) },
    ]);
  });

  it("no_budget_this_month inverts the budgets set AND a completed method setup", async () => {
    // u2 has a legacy `budgets` row; u3 is on a budget METHOD (no `budgets`
    // rows, but a completed budget_setup). Both must be excluded — only u1,
    // who has neither, is in the cohort. Regression: method users were
    // mis-flagged as "no budget" because only the `budgets` table was checked.
    setupSqlRouter([
      (sql) => sql.includes("FROM coach_connections")
        ? { all: async () => ({ results: [
            { customer_id: "u1", full_name: "Pat" },
            { customer_id: "u2", full_name: "Sam" },
            { customer_id: "u3", full_name: "Lee" },
          ] }) }
        : null,
      (sql) => sql.includes("FROM budget_setup")
        ? { all: async () => ({ results: [{ user_id: "u3" }] }) }       // u3 budgets via a method
        : null,
      (sql) => sql.includes("FROM budgets")
        ? { all: async () => ({ results: [{ user_id: "u2" }] }) }       // u2 has a classic budget
        : null,
    ]);
    const r = await computeCohort("c-1", "no_budget_this_month");
    const ids = r.map((x) => x.clientId).sort();
    expect(ids).toEqual(["u1"]);
  });

  it("goal_at_risk dedups multiple at-risk goals per user", async () => {
    setupSqlRouter([
      (sql) => sql.includes("FROM coach_connections")
        ? { all: async () => ({ results: [{ customer_id: "u1", full_name: "Pat" }] }) }
        : null,
      (sql) => sql.includes("FROM goals")
        ? { all: async () => ({ results: [
            { user_id: "u1", goal_name: "Vacation", current_amount_cents: 100_00, target_amount_cents: 1000_00, target_date: "2026-08-01" },
            { user_id: "u1", goal_name: "Emergency",   current_amount_cents: 200_00, target_amount_cents: 1000_00, target_date: "2026-09-01" },
          ] }) }
        : null,
    ]);
    const r = await computeCohort("c-1", "goal_at_risk");
    expect(r).toHaveLength(1);
    expect(r[0]!.clientId).toBe("u1");
    // Signal includes the first matching goal name.
    expect(r[0]!.signal).toMatch(/Vacation/);
  });
});
