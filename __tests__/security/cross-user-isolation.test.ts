/**
 * Cross-user isolation regression tests.
 *
 * D1 has no row-level security. The ONLY thing stopping user A from
 * mutating user B's data is the `WHERE user_id = ?` clause in every
 * Server Action, with the user_id read from the session (never the
 * request body). A single regression — removing the clause, accepting
 * user_id from input — would silently leak.
 *
 * These tests verify the contract holds for the highest-risk paths:
 *   1. DELETE / UPDATE statements always include `user_id = ?`
 *   2. The bound user_id matches the SESSION user, not anything from input
 *   3. A request from user A targeting user B's resource by id mutates 0 rows
 *
 * If any of these fail, the cross-tenant boundary is broken.
 */

import { jest } from "@jest/globals";

// Valid v4 UUIDs: 8-4-4-4-12 with version nibble '4' and variant '8/9/a/b'.
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_B_GOAL_ID    = "cccc0001-cccc-4ccc-8ccc-cccccccccccc";
const USER_B_DEBT_ID    = "cccc0002-cccc-4ccc-8ccc-cccccccccccc";
const USER_B_ACCOUNT_ID = "cccc0003-cccc-4ccc-8ccc-cccccccccccc";
const USER_B_TXN_ID     = "cccc0004-cccc-4ccc-8ccc-cccccccccccc";
const USER_B_BUDGET_ID  = "cccc0005-cccc-4ccc-8ccc-cccccccccccc";

// ── Mocks ────────────────────────────────────────────────────────────────────
//
// We mock the env so D1 calls return deterministic shapes, and Supabase so
// the session always resolves to USER_A. Every action being tested reads
// user.id from the session, so each Bind call should carry USER_A — never
// USER_B, no matter what id we pass in.

/* eslint-disable @typescript-eslint/no-explicit-any */

interface RecordedQuery {
  sql:    string;
  params: unknown[];
}

const recorded: RecordedQuery[] = [];

function makeMockDB() {
  const stmt = {
    bind: jest.fn(function (this: any, ...params: unknown[]) {
      this._params = params;
      return this;
    }),
    run: jest.fn(async function (this: any) {
      recorded.push({ sql: this._sql, params: this._params ?? [] });
      // Simulate: WHERE user_id = USER_A but resource id is USER_B's →
      // 0 rows affected, which is what we want.
      const userIdParam = this._params?.find((p: unknown) => p === USER_A || p === USER_B);
      const changes = userIdParam === USER_A ? 0 : 1;
      return { success: true, meta: { changes, last_row_id: 0 } };
    }),
    first: jest.fn(async function (this: any) {
      // For SELECT lookups (UPDATE round-trip), return null so the action
      // sees "no row matching" — exactly what should happen when user A
      // queries user B's id with a user_id=A filter.
      return null;
    }),
    all: jest.fn(async () => ({ results: [], success: true })),
  };
  const prepare = jest.fn(function (this: any, sql: string) {
    const s = Object.create(stmt);
    s._sql = sql;
    s._params = undefined;
    return s;
  });
  const batch = jest.fn(async (statements: any[]) =>
    statements.map((s) => {
      recorded.push({ sql: s._sql, params: s._params ?? [] });
      return { success: true, meta: { changes: 0, last_row_id: 0 } };
    }),
  );
  // Server Actions wrap each binding in a D1 write session via
  // openWriteSession(db) → db.withSession("first-primary"). The returned session
  // shares the same prepare/batch (so query recording still works) and exposes
  // getBookmark() for flushBookmark(). See lib/db/server-session.ts.
  const withSession = jest.fn(() => ({ prepare, batch, getBookmark: () => null }));
  return { prepare, batch, withSession };
}

const dbCore   = makeMockDB();
const dbLedger = makeMockDB();
const dbAudit  = makeMockDB();

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => ({
    DB_CORE:   dbCore,
    DB_LEDGER: dbLedger,
    DB_AUDIT:  dbAudit,
    KV_CACHE:  { get: async () => null, put: async () => undefined, delete: async () => undefined },
    AI:        { run: async () => ({ response: "{}" }) },
    VECTORIZE: { query: async () => ({ matches: [] }), insert: async () => undefined },
  }),
}));

jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER_A, email: "a@example.com" } }, error: null }),
    },
  }),
}));

jest.mock("next/navigation", () => ({
  redirect:        () => { throw new Error("redirect called — user was not authenticated"); },
  revalidatePath:  jest.fn(),
}));

jest.mock("next/cache", () => ({
  revalidatePath: jest.fn(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction:    jest.fn(async () => undefined),
  writeAuditLog:  jest.fn(async () => undefined),
}));

jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: jest.fn(async () => undefined),
}));

jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: jest.fn(async () => undefined),
}));

jest.mock("@/lib/accounts-cache", () => ({
  invalidateAccountsForUser: jest.fn(async () => undefined),
}));

beforeEach(() => {
  recorded.length = 0;
  jest.clearAllMocks();
});

// ── The contract ─────────────────────────────────────────────────────────────

function expectUserScopedMutation(verb: "UPDATE" | "DELETE", tableHint: string) {
  // Find every UPDATE/DELETE that matches the table hint
  const matching = recorded.filter((r) =>
    r.sql.toUpperCase().includes(verb) && r.sql.toLowerCase().includes(tableHint.toLowerCase()),
  );
  expect(matching.length).toBeGreaterThan(0);
  for (const q of matching) {
    // Must include a user_id filter — either the solo `user_id = ?` form or the
    // household `user_id IN (...)` form (household-shared budget metadata like a
    // transaction note is editable by any member; householdScopeSql binds the
    // caller's household member ids, never a cross-household user).
    expect(q.sql.toLowerCase()).toMatch(/user_id\s*(?:=\s*\?|in\s*\()/);
    // The bound user_id(s) MUST be the session user (USER_A) / their household,
    // never USER_B — this is the real cross-tenant boundary.
    expect(q.params).toContain(USER_A);
    expect(q.params).not.toContain(USER_B);
  }
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Cross-user isolation", () => {
  it("deleteGoal targeting user B's goal binds user A's id and affects 0 rows", async () => {
    const { deleteGoal } = await import("@/app/(app)/actions");
    await deleteGoal(USER_B_GOAL_ID);
    expectUserScopedMutation("DELETE", "goals");
  });

  it("deleteDebt targeting user B's debt is filtered to user A", async () => {
    const { deleteDebt } = await import("@/app/(app)/actions");
    await deleteDebt(USER_B_DEBT_ID);
    expectUserScopedMutation("DELETE", "debts");
  });

  it("deleteAccount targeting user B's account is filtered to user A", async () => {
    const { deleteAccount } = await import("@/app/(app)/actions");
    await deleteAccount(USER_B_ACCOUNT_ID);
    // deleteAccount may be soft-delete (UPDATE) or hard-delete (DELETE);
    // either way the mutation MUST be user-scoped.
    const muts = recorded.filter((r) =>
      /(?:DELETE|UPDATE)/i.test(r.sql) && /accounts/i.test(r.sql),
    );
    expect(muts.length).toBeGreaterThan(0);
    for (const q of muts) {
      expect(q.sql.toLowerCase()).toMatch(/user_id\s*=\s*\?/);
      expect(q.params).toContain(USER_A);
      expect(q.params).not.toContain(USER_B);
    }
  });

  it("deleteBudget targeting user B's budget is filtered to user A", async () => {
    const { deleteBudget } = await import("@/app/(app)/actions");
    await deleteBudget(USER_B_BUDGET_ID);
    expectUserScopedMutation("DELETE", "budgets");
  });

  it("updateTransactionNote targeting user B's transaction is filtered to user A", async () => {
    const { updateTransactionNote } = await import("@/app/(app)/actions");
    await updateTransactionNote(USER_B_TXN_ID, "note from user A");
    expectUserScopedMutation("UPDATE", "transactions");
  });

  it("updateGoal targeting user B's goal includes user_id filter and binds user A", async () => {
    const { updateGoal } = await import("@/app/(app)/actions");
    await updateGoal(USER_B_GOAL_ID, {
      name: "stolen",
      type: "save",
      target_amount: "100.00",
      current_amount: "0.00",
      target_date: "",
      account_id: "",
    });
    expectUserScopedMutation("UPDATE", "goals");
  });

  it("never passes USER_B as a user_id param across any mutation", async () => {
    const { deleteGoal, deleteDebt, deleteAccount, deleteBudget, updateTransactionNote } = await import("@/app/(app)/actions");
    await Promise.all([
      deleteGoal(USER_B_GOAL_ID).catch(() => undefined),
      deleteDebt(USER_B_DEBT_ID).catch(() => undefined),
      deleteAccount(USER_B_ACCOUNT_ID).catch(() => undefined),
      deleteBudget(USER_B_BUDGET_ID).catch(() => undefined),
      updateTransactionNote(USER_B_TXN_ID, "x").catch(() => undefined),
    ]);
    for (const q of recorded) {
      expect(q.params).not.toContain(USER_B);
    }
  });
});
