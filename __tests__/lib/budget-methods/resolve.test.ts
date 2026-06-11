/**
 * Resolution-order tests for lib/budget-methods/resolve.ts — the contract
 * every method-aware surface depends on:
 *   coach override → client's own budget_setup → coach default (choice off)
 *   → null.
 */

import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import type { CompoundEnv } from "@/lib/db/env";

interface FakeRows {
  connection?: { coach_id: string; budget_method: string | null } | null;
  setup?: { budget_method: string; completed_at: string | null } | null;
  coachSettings?: { default_budget_method: string; allow_client_choice: number } | null;
}

/** Minimal D1 stub: routes prepare() by table name in the SQL. */
function fakeEnv(rows: FakeRows): CompoundEnv {
  const db = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes("coach_connections")) return rows.connection ?? null;
              if (sql.includes("coach_settings"))    return rows.coachSettings ?? null;
              if (sql.includes("budget_setup")) {
                if (!rows.setup) return null;
                return {
                  id: "00000000-0000-0000-0000-000000000001",
                  user_id: "00000000-0000-0000-0000-000000000002",
                  budget_method: rows.setup.budget_method,
                  setup_version: 1,
                  monthly_income_cents: null,
                  method_data: "{}",
                  completed_at: rows.setup.completed_at,
                  created_at: "2026-06-01T00:00:00Z",
                  updated_at: "2026-06-01T00:00:00Z",
                };
              }
              return null;
            },
          };
        },
      };
    },
  };
  return { DB_CORE: db } as unknown as CompoundEnv;
}

const USER = "00000000-0000-0000-0000-000000000002";

describe("resolveClientBudgetMethodDetailed", () => {
  it("returns null/none for a direct signup with nothing set", async () => {
    const r = await resolveClientBudgetMethodDetailed(fakeEnv({}), USER);
    expect(r).toMatchObject({ method: null, source: "none", allowClientChoice: true, coachDefault: null });
  });

  it("a coach per-client override wins over everything", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection:    { coach_id: "c1", budget_method: "zero_based" },
        setup:         { budget_method: "plan_ahead", completed_at: "2026-06-01T00:00:00Z" },
        coachSettings: { default_budget_method: "plan_ahead", allow_client_choice: 0 },
      }),
      USER,
    );
    expect(r.method).toBe("zero_based");
    expect(r.source).toBe("coach_override");
  });

  it("the client's own setup row beats the coach default (no cascade)", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection:    { coach_id: "c1", budget_method: null },
        setup:         { budget_method: "plan_ahead", completed_at: null }, // mid-onboarding
        coachSettings: { default_budget_method: "zero_based", allow_client_choice: 0 },
      }),
      USER,
    );
    expect(r.method).toBe("plan_ahead");
    expect(r.source).toBe("own_setup");
  });

  it("falls back to the coach default when choice is off and no setup exists", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection:    { coach_id: "c1", budget_method: null },
        coachSettings: { default_budget_method: "zero_based", allow_client_choice: 0 },
      }),
      USER,
    );
    expect(r.method).toBe("zero_based");
    expect(r.source).toBe("coach_default");
    expect(r.allowClientChoice).toBe(false);
  });

  it("returns null with the default as a recommendation when the coach allows choice", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection:    { coach_id: "c1", budget_method: null },
        coachSettings: { default_budget_method: "zero_based", allow_client_choice: 1 },
      }),
      USER,
    );
    expect(r.method).toBeNull();
    expect(r.source).toBe("none");
    expect(r.allowClientChoice).toBe(true);
    expect(r.coachDefault).toBe("zero_based");
  });

  it("keeps the client's own method after a coach disconnect", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection: null, // disconnected — historical override on the removed row is ignored
        setup:      { budget_method: "zero_based", completed_at: "2026-06-01T00:00:00Z" },
      }),
      USER,
    );
    expect(r.method).toBe("zero_based");
    expect(r.source).toBe("own_setup");
    expect(r.setupComplete).toBe(true);
  });

  it("ignores an unknown budget_method value on the connection", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        connection:    { coach_id: "c1", budget_method: "not_a_method" },
        coachSettings: { default_budget_method: "plan_ahead", allow_client_choice: 0 },
      }),
      USER,
    );
    expect(r.method).toBe("plan_ahead");
    expect(r.source).toBe("coach_default");
  });
});
