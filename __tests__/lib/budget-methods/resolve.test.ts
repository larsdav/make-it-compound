/**
 * Resolution-order tests for lib/budget-methods/resolve.ts — the contract
 * every method-aware surface depends on:
 *   coach override → client's own budget_setup → coach default (choice off)
 *   → null.
 * Plus the Gap 2 household layer: a household member with no setup of their
 * own resolves as the budget OWNER (getBudgetView) with client choice off.
 */

import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import type { CompoundEnv } from "@/lib/db/env";

interface FakeRows {
  connection?: { coach_id: string; budget_method: string | null } | null;
  setup?: { budget_method: string; completed_at: string | null } | null;
  coachSettings?: { default_budget_method: string; allow_client_choice: number } | null;
  /** Household membership for the CALLER (null/omitted = solo). */
  household?: { householdId: string; ownerId: string } | null;
  /** user_ids that have an ACTIVE budget_setup row (the getBudgetView
   *  existence read). Defaults to [USER] when `setup` is provided. */
  setupOwnerIds?: string[];
  /** The OWNER's setup row, served to dbGetBudgetSetup on the partner-view
   *  path (when getBudgetView resolved to the owner). */
  ownerSetup?: { budget_method: string; completed_at: string | null } | null;
}

function setupRow(userId: string, s: { budget_method: string; completed_at: string | null }) {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    user_id: userId,
    budget_method: s.budget_method,
    setup_version: 1,
    monthly_income_cents: null,
    method_data: "{}",
    completed_at: s.completed_at,
    created_at: "2026-06-01T00:00:00Z",
    updated_at: "2026-06-01T00:00:00Z",
  };
}

/** Minimal D1+KV stub: routes prepare() by table name in the SQL; the KV
 *  cache always misses so the household scope is recomputed per call. */
function fakeEnv(rows: FakeRows): CompoundEnv {
  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          return {
            async first() {
              // getHouseholdReadScope's profile→household lookup
              if (sql.includes("households h")) {
                return rows.household
                  ? { household_id: rows.household.householdId, owner_id: rows.household.ownerId }
                  : null;
              }
              if (sql.includes("full_name")) return { full_name: "Alex Owner" };
              if (sql.includes("coach_connections")) return rows.connection ?? null;
              if (sql.includes("coach_settings"))    return rows.coachSettings ?? null;
              if (sql.includes("budget_setup")) {
                // dbGetBudgetSetup — keyed by the bound user id so the
                // partner-view path can serve the OWNER's row.
                const forUser = String(binds[0]);
                if (rows.household && forUser === rows.household.ownerId && rows.ownerSetup) {
                  return setupRow(forUser, rows.ownerSetup);
                }
                if (!rows.setup) return null;
                return setupRow(forUser, rows.setup);
              }
              return null;
            },
            async all() {
              // getBudgetView's budget_setup existence read (user_id IN (...))
              if (sql.includes("SELECT user_id FROM budget_setup")) {
                const owners = rows.setupOwnerIds ?? (rows.setup ? [String(binds[0])] : []);
                return { results: owners.map((user_id) => ({ user_id })) };
              }
              // getHouseholdReadScope's member list
              if (sql.includes("FROM profiles WHERE household_id")) {
                const ids = rows.household ? [rows.household.ownerId, USER] : [USER];
                return { results: ids.map((id) => ({ id })) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  const kv = {
    get: async () => null,
    put: async () => undefined,
    delete: async () => undefined,
  };
  return { DB_CORE: db, KV_CACHE: kv } as unknown as CompoundEnv;
}

const USER  = "00000000-0000-0000-0000-000000000002";
const OWNER = "00000000-0000-0000-0000-000000000009";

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

  it("household partner with no setup resolves the owner's method, choice off (Gap 2)", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        household:     { householdId: "hh-1", ownerId: OWNER },
        setupOwnerIds: [OWNER], // partner has no active setup of their own
        ownerSetup:    { budget_method: "fifty_thirty_twenty", completed_at: "2026-06-01T00:00:00Z" },
      }),
      USER,
    );
    expect(r.method).toBe("fifty_thirty_twenty");
    expect(r.source).toBe("own_setup"); // the OWNER's setup, resolved as the budget subject
    expect(r.setupComplete).toBe(true);
    expect(r.allowClientChoice).toBe(false); // partners never pick the method
  });

  it("household member WITH their own active setup keeps resolving as themselves", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        household:     { householdId: "hh-1", ownerId: OWNER },
        setupOwnerIds: [USER, OWNER],
        setup:         { budget_method: "plan_ahead", completed_at: "2026-06-01T00:00:00Z" },
        ownerSetup:    { budget_method: "zero_based", completed_at: "2026-06-01T00:00:00Z" },
      }),
      USER,
    );
    expect(r.method).toBe("plan_ahead");
    expect(r.allowClientChoice).toBe(true);
  });

  it("household member resolves as self when the owner has no setup either", async () => {
    const r = await resolveClientBudgetMethodDetailed(
      fakeEnv({
        household:     { householdId: "hh-1", ownerId: OWNER },
        setupOwnerIds: [],
      }),
      USER,
    );
    expect(r.method).toBeNull();
    expect(r.source).toBe("none");
    expect(r.allowClientChoice).toBe(true);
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
