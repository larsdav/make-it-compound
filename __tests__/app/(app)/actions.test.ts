/**
 * Tests for app/(app)/actions.ts — Zod input validation + happy paths
 * against the D1 mock.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  waitUntil:   (_p: Promise<unknown>) => { /* no-op in tests */ },
}));

const mockGetUser = jest.fn();
const mockRevalidatePath = jest.fn();
const mockRedirect = jest.fn();

jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

jest.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: jest.fn(),
  detectReadRateBurst: jest.fn(),
  detectFailedLoginBurst: jest.fn(),
  detectPlaidWebhookTamper: jest.fn(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn(),
  writeAuditLog: jest.fn(),
}));

// Control the household read scope (keep the pure `householdScopeSql` real) so
// a member can act on a sibling's row in the split test below.
const mockHouseholdScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return { ...actual, getHouseholdReadScope: (...a: unknown[]) => mockHouseholdScope(...a) };
});

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: jest.fn().mockReturnValue({
    auth: { admin: { deleteUser: jest.fn(), signOut: jest.fn(), listUsers: jest.fn().mockResolvedValue({ data: { users: [] } }) } },
  }),
}));

jest.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

// Categorization runs after createTransaction — stub to a fixed category.
jest.mock("@/lib/ai/categorize", () => ({
  categorizePlaidTransactions: jest.fn(async () => []),
}));

const VALID_UUID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const USER_B     = "b2c3d4e5-f6a7-4890-abcd-ef1234567890";
const AUTH_USER = { id: VALID_UUID, email: "user@test.com" };

function setupAuthUser(u = AUTH_USER) {
  mockGetUser.mockResolvedValue({ data: { user: u } });
}

function setupNoUser() {
  mockGetUser.mockResolvedValue({ data: { user: null } });
  mockRedirect.mockImplementation(() => { throw new Error("redirect"); });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRevalidatePath.mockClear();
  mockRedirect.mockClear();
  // Solo by default so existing single-user tests are unaffected.
  mockHouseholdScope.mockResolvedValue({ userIds: [VALID_UUID], isShared: false, ownerId: null, householdId: null });
  // Make every D1 .first() / .all() / .run() succeed quietly.
  for (const db of [env.DB_CORE, env.DB_LEDGER, env.DB_AUDIT]) {
    let lastSql = "";
    db.prepare.mockImplementation((sql: string) => { lastSql = sql; return db._stmt; });
    db._stmt.bind.mockReturnValue(db._stmt);
    db._stmt.first.mockResolvedValue({ s: 0 });
    // The manual-entry actions verify account_id/category_id ownership
    // against the household scope (audit 2026-07-01 TXN-8). Answer those
    // lookups with the VALID_UUID id the fixtures use so happy-path tests
    // pass the guard; everything else keeps the historical empty result.
    db._stmt.all.mockImplementation(async () => {
      if (/SELECT id FROM (accounts|categories) WHERE id IN/.test(lastSql)) {
        return { results: [{ id: VALID_UUID }], meta: {}, success: true };
      }
      return { results: [], meta: {}, success: true };
    });
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  }
});

// ── updateProfile ────────────────────────────────────────────────────────────

describe("updateProfile", () => {
  it("returns error for invalid input (name too long)", async () => {
    setupAuthUser();
    const { updateProfile } = await import("@/app/(app)/actions");
    const res = await updateProfile({ full_name: "a".repeat(101), household_size: "4", monthly_income: "5000" });
    expect(res.error).toBeDefined();
    expect(res.fieldErrors).toMatchObject({ full_name: expect.any(String) });
  });

  it("returns error for non-numeric household_size", async () => {
    setupAuthUser();
    const { updateProfile } = await import("@/app/(app)/actions");
    const res = await updateProfile({ full_name: "David", household_size: "abc", monthly_income: "5000" });
    expect(res.error).toBeDefined();
    expect(res.fieldErrors).toMatchObject({ household_size: expect.any(String) });
  });

  it("returns error for invalid monthly_income", async () => {
    setupAuthUser();
    const { updateProfile } = await import("@/app/(app)/actions");
    const res = await updateProfile({ full_name: "David", household_size: "2", monthly_income: "not-a-number" });
    expect(res.error).toBeDefined();
    expect(res.fieldErrors).toMatchObject({ monthly_income: expect.any(String) });
  });

  it("accepts valid input", async () => {
    setupAuthUser();
    const { updateProfile } = await import("@/app/(app)/actions");
    const res = await updateProfile({ full_name: "David", household_size: "2", monthly_income: "5000.00" });
    expect(res).not.toHaveProperty("error");
  });

  it("redirects when not authenticated", async () => {
    setupNoUser();
    const { updateProfile } = await import("@/app/(app)/actions");
    await expect(
      updateProfile({ full_name: "David", household_size: "2", monthly_income: "5000" }),
    ).rejects.toThrow("redirect");
  });
});

// ── saveTimezone ─────────────────────────────────────────────────────────────

describe("saveTimezone", () => {
  it("accepts a valid IANA timezone and calls DB update", async () => {
    setupAuthUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await saveTimezone("America/New_York");
    expect(env.DB_CORE._stmt.run).toHaveBeenCalled();
  });

  it("accepts UTC explicitly", async () => {
    setupAuthUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await saveTimezone("UTC");
    expect(env.DB_CORE._stmt.run).toHaveBeenCalled();
  });

  it("rejects a timezone string that fails the IANA format guard", async () => {
    setupAuthUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await saveTimezone("'; DROP TABLE profiles; --");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects an empty string", async () => {
    setupAuthUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await saveTimezone("");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects a plain word without a slash (not valid IANA)", async () => {
    setupAuthUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await saveTimezone("Eastern");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("redirects when not authenticated", async () => {
    setupNoUser();
    const { saveTimezone } = await import("@/app/(app)/actions");
    await expect(saveTimezone("America/Chicago")).rejects.toThrow("redirect");
  });
});

// ── upsertBudgets ────────────────────────────────────────────────────────────

describe("upsertBudgets", () => {
  it("returns error for non-UUID category_id", async () => {
    setupAuthUser();
    const { upsertBudgets } = await import("@/app/(app)/actions");
    const res = await upsertBudgets([{ category_id: "not-a-uuid", month: "2026-05-01", amount_cents: 10000 }]);
    expect(res).toEqual({ error: "Invalid budget data" });
  });

  it("returns error for invalid month format", async () => {
    setupAuthUser();
    const { upsertBudgets } = await import("@/app/(app)/actions");
    const res = await upsertBudgets([{ category_id: VALID_UUID, month: "2026-05", amount_cents: 10000 }]);
    expect(res).toEqual({ error: "Invalid budget data" });
  });

  it("returns error for negative amount_cents", async () => {
    setupAuthUser();
    const { upsertBudgets } = await import("@/app/(app)/actions");
    const res = await upsertBudgets([{ category_id: VALID_UUID, month: "2026-05-01", amount_cents: -100 }]);
    expect(res).toEqual({ error: "Invalid budget data" });
  });

  it("accepts valid budget items", async () => {
    setupAuthUser();
    const { upsertBudgets } = await import("@/app/(app)/actions");
    const res = await upsertBudgets([{ category_id: VALID_UUID, month: "2026-05-01", amount_cents: 50000 }]);
    expect(res).not.toHaveProperty("error");
  });
});

describe("deleteBudget", () => {
  it("returns error for non-UUID id", async () => {
    setupAuthUser();
    const { deleteBudget } = await import("@/app/(app)/actions");
    const res = await deleteBudget("not-a-uuid");
    expect(res).toEqual({ error: "Invalid id" });
  });

  it("accepts valid UUID", async () => {
    setupAuthUser();
    const { deleteBudget } = await import("@/app/(app)/actions");
    const res = await deleteBudget(VALID_UUID);
    expect(res).not.toHaveProperty("error");
  });
});

// ── createGoal ───────────────────────────────────────────────────────────────

describe("createGoal", () => {
  const validGoal = {
    name: "Emergency Fund",
    type: "emergency_fund",
    target_amount: "10000",
    current_amount: "1000",
    target_date: "2027-01-01",
    account_id: VALID_UUID,
  };

  it("returns error for empty name", async () => {
    setupAuthUser();
    const { createGoal } = await import("@/app/(app)/actions");
    expect(await createGoal({ ...validGoal, name: "" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for name too long", async () => {
    setupAuthUser();
    const { createGoal } = await import("@/app/(app)/actions");
    expect(await createGoal({ ...validGoal, name: "a".repeat(101) })).toEqual({ error: "Invalid input" });
  });

  it("returns error for invalid target_amount", async () => {
    setupAuthUser();
    const { createGoal } = await import("@/app/(app)/actions");
    expect(await createGoal({ ...validGoal, target_amount: "abc" })).toEqual({ error: "Invalid input" });
  });

  it("accepts valid goal", async () => {
    setupAuthUser();
    const { createGoal } = await import("@/app/(app)/actions");
    expect(await createGoal(validGoal)).not.toHaveProperty("error");
  });

  it("accepts goal with empty target_date", async () => {
    setupAuthUser();
    const { createGoal } = await import("@/app/(app)/actions");
    expect(await createGoal({ ...validGoal, target_date: "" })).not.toHaveProperty("error");
  });
});

// ── createDebt ───────────────────────────────────────────────────────────────

describe("createDebt", () => {
  const validDebt = {
    name: "Car Loan",
    type: "auto",
    balance: "15000",
    original_balance: "20000",
    apr: "5.25",
    min_payment: "350",
    payoff_strategy: "avalanche",
    account_id: VALID_UUID,
  };

  it("returns error for empty name", async () => {
    setupAuthUser();
    const { createDebt } = await import("@/app/(app)/actions");
    expect(await createDebt({ ...validDebt, name: "" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for invalid payoff_strategy", async () => {
    setupAuthUser();
    const { createDebt } = await import("@/app/(app)/actions");
    expect(await createDebt({ ...validDebt, payoff_strategy: "random" })).toEqual({ error: "Invalid input" });
  });

  it("accepts empty payoff_strategy", async () => {
    setupAuthUser();
    const { createDebt } = await import("@/app/(app)/actions");
    expect(await createDebt({ ...validDebt, payoff_strategy: "" })).not.toHaveProperty("error");
  });

  it("accepts valid debt", async () => {
    setupAuthUser();
    const { createDebt } = await import("@/app/(app)/actions");
    expect(await createDebt(validDebt)).not.toHaveProperty("error");
  });
});

// ── createTransaction ────────────────────────────────────────────────────────

describe("createTransaction", () => {
  const validTxn = {
    date: "2026-05-15",
    name: "Grocery Store",
    amount: "85.50",
    category_id: VALID_UUID,
    account_id: VALID_UUID,
    notes: "",
    is_income: false,
  };

  it("returns error for invalid date format", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction({ ...validTxn, date: "05/15/2026" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for empty name", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction({ ...validTxn, name: "" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for invalid amount", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction({ ...validTxn, amount: "abc" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for notes too long", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction({ ...validTxn, notes: "a".repeat(501) })).toEqual({ error: "Invalid input" });
  });

  it("accepts valid expense", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction(validTxn)).not.toHaveProperty("error");
  });

  it("accepts valid income transaction", async () => {
    setupAuthUser();
    const { createTransaction } = await import("@/app/(app)/actions");
    expect(await createTransaction({ ...validTxn, is_income: true, amount: "5000" })).not.toHaveProperty("error");
  });
});

// ── updateTransactionCategory ────────────────────────────────────────────────

describe("updateTransactionCategory", () => {
  it("returns error for invalid transaction id", async () => {
    setupAuthUser();
    const { updateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await updateTransactionCategory("bad-id", VALID_UUID)).toEqual({ error: "Invalid id" });
  });

  it("returns error for invalid category id (non-null)", async () => {
    setupAuthUser();
    const { updateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await updateTransactionCategory(VALID_UUID, "bad-category")).toEqual({ error: "Invalid category" });
  });

  it("accepts null category_id (uncategorize)", async () => {
    setupAuthUser();
    const { updateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await updateTransactionCategory(VALID_UUID, null)).not.toHaveProperty("error");
  });

  it("accepts valid transaction and category UUIDs", async () => {
    setupAuthUser();
    const { updateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await updateTransactionCategory(VALID_UUID, VALID_UUID)).not.toHaveProperty("error");
  });
});

// ── deleteTransaction ────────────────────────────────────────────────────────

describe("deleteTransaction", () => {
  it("returns error for non-UUID id", async () => {
    setupAuthUser();
    const { deleteTransaction } = await import("@/app/(app)/actions");
    expect(await deleteTransaction("not-a-uuid")).toEqual({ error: "Invalid id" });
  });

  it("accepts valid UUID", async () => {
    setupAuthUser();
    const { deleteTransaction } = await import("@/app/(app)/actions");
    expect(await deleteTransaction(VALID_UUID)).not.toHaveProperty("error");
  });
});

// ── createAccount ────────────────────────────────────────────────────────────

describe("createAccount", () => {
  const validAccount = {
    name: "Chase Checking",
    institution_name: "Chase",
    mask: "1234",
    type: "depository",
    subtype: "checking",
    current_balance: "2500.00",
    available_balance: "2400.00",
  };

  it("returns error for empty name", async () => {
    setupAuthUser();
    const { createAccount } = await import("@/app/(app)/actions");
    expect(await createAccount({ ...validAccount, name: "" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for invalid current_balance", async () => {
    setupAuthUser();
    const { createAccount } = await import("@/app/(app)/actions");
    expect(await createAccount({ ...validAccount, current_balance: "abc" })).toEqual({ error: "Invalid input" });
  });

  it("accepts valid account", async () => {
    setupAuthUser();
    const { createAccount } = await import("@/app/(app)/actions");
    expect(await createAccount(validAccount)).not.toHaveProperty("error");
  });

  it("accepts negative balance (credit card)", async () => {
    setupAuthUser();
    const { createAccount } = await import("@/app/(app)/actions");
    expect(await createAccount({ ...validAccount, current_balance: "-500.00" })).not.toHaveProperty("error");
  });

  // Regression: the locked "Add account" forms for non-bank kinds
  // (loan/vehicle/other/investment) hide the Institution / Last-4 / Available
  // fields, so Object.fromEntries(formData) omits those keys. The schema must
  // treat them as optional or these adds fail with "Invalid input".
  it("accepts a non-bank account that omits institution/mask/available", async () => {
    setupAuthUser();
    const { createAccount } = await import("@/app/(app)/actions");
    const nonBank = {
      name: "My Car",
      type: "other",
      subtype: "vehicle",
      current_balance: "18000.00",
    } as Parameters<typeof createAccount>[0];
    expect(await createAccount(nonBank)).not.toHaveProperty("error");
  });
});

// ── createCategory ───────────────────────────────────────────────────────────

describe("createCategory", () => {
  const validCategory = {
    name: "Groceries",
    icon: "🛒",
    color: "#085041",
    is_income: false,
  };

  it("returns error for empty name", async () => {
    setupAuthUser();
    const { createCategory } = await import("@/app/(app)/actions");
    expect(await createCategory({ ...validCategory, name: "" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for invalid color hex", async () => {
    setupAuthUser();
    const { createCategory } = await import("@/app/(app)/actions");
    expect(await createCategory({ ...validCategory, color: "green" })).toEqual({ error: "Invalid input" });
  });

  it("returns error for color with wrong length", async () => {
    setupAuthUser();
    const { createCategory } = await import("@/app/(app)/actions");
    expect(await createCategory({ ...validCategory, color: "#abc" })).toEqual({ error: "Invalid input" });
  });

  it("accepts valid category", async () => {
    setupAuthUser();
    // MAX(sort_order) lookup returns 5; subsequent inserts succeed.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ s: 5 });
    const { createCategory } = await import("@/app/(app)/actions");
    expect(await createCategory(validCategory)).not.toHaveProperty("error");
  });
});

// ── bulkUpdateTransactionCategory ────────────────────────────────────────────

describe("bulkUpdateTransactionCategory", () => {
  it("returns error for empty ids array", async () => {
    setupAuthUser();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await bulkUpdateTransactionCategory([], VALID_UUID)).toEqual({ error: "Invalid ids" });
  });

  it("returns error for non-UUID in ids array", async () => {
    setupAuthUser();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await bulkUpdateTransactionCategory(["not-a-uuid"], VALID_UUID)).toEqual({ error: "Invalid ids" });
  });

  it("accepts valid ids with null category", async () => {
    setupAuthUser();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/actions");
    expect(await bulkUpdateTransactionCategory([VALID_UUID], null)).not.toHaveProperty("error");
  });
});

// ── updateTransactionNote ────────────────────────────────────────────────────

describe("updateTransactionNote", () => {
  it("returns error for invalid id", async () => {
    setupAuthUser();
    const { updateTransactionNote } = await import("@/app/(app)/actions");
    expect(await updateTransactionNote("bad", "a note")).toEqual({ error: "Invalid id" });
  });

  it("returns error when note exceeds 500 chars", async () => {
    setupAuthUser();
    const { updateTransactionNote } = await import("@/app/(app)/actions");
    expect(await updateTransactionNote(VALID_UUID, "a".repeat(501))).toEqual({ error: "Note too long" });
  });

  it("accepts valid note", async () => {
    setupAuthUser();
    const { updateTransactionNote } = await import("@/app/(app)/actions");
    expect(await updateTransactionNote(VALID_UUID, "Lunch with client")).not.toHaveProperty("error");
  });
});

// ── copyLastMonthBudget ──────────────────────────────────────────────────────

describe("copyLastMonthBudget", () => {
  it("returns error for invalid month format", async () => {
    setupAuthUser();
    const { copyLastMonthBudget } = await import("@/app/(app)/actions");
    expect(await copyLastMonthBudget("2026-05")).toEqual({ error: "Invalid month" });
  });
});

// ── splitTransaction (household) ──────────────────────────────────────────────
//
// A member may split a SIBLING's transaction, but the split rows must stay
// keyed to the OWNER's user_id (whose row it is) — not the editing member's.
// This guards the subtlest re-key in the shared-edit change.
describe("splitTransaction — household re-key", () => {
  it("writes split rows under the OWNER's user_id, not the editing member's", async () => {
    setupAuthUser(); // caller = VALID_UUID
    mockHouseholdScope.mockResolvedValue({
      userIds: [VALID_UUID, USER_B], isShared: true, ownerId: VALID_UUID, householdId: "hh",
    });
    // The parent transaction is owned by USER_B (the sibling).
    env.DB_LEDGER._stmt.first.mockResolvedValue({ amount_cents: 1000, user_id: USER_B });

    // Capture DB_CORE prepares/binds — transaction_splits lives in core.
    const coreCalls: { sql: string; bindings: unknown[] }[] = [];
    let last: { sql: string; bindings: unknown[] } = { sql: "", bindings: [] };
    env.DB_CORE.prepare.mockImplementation((sql: string) => {
      last = { sql, bindings: [] };
      return env.DB_CORE._stmt;
    });
    env.DB_CORE._stmt.bind.mockImplementation((...args: unknown[]) => {
      last.bindings = args;
      coreCalls.push(last);
      return env.DB_CORE._stmt;
    });

    const { splitTransaction } = await import("@/app/(app)/actions");
    const res = await splitTransaction(VALID_UUID, [
      { category_id: null, amount: "5.00", note: "" },
      { category_id: null, amount: "5.00", note: "" },
    ]);
    expect(res).not.toHaveProperty("error");

    // Each INSERT binds user_id (3rd position) = the OWNER (USER_B).
    const inserts = coreCalls.filter((c) => /INSERT INTO transaction_splits/.test(c.sql));
    expect(inserts).toHaveLength(2);
    for (const ins of inserts) expect(ins.bindings[2]).toBe(USER_B);
    // The pre-insert clear is scoped to the owner too: (transaction_id, ownerId).
    const del = coreCalls.find((c) => /DELETE FROM transaction_splits/.test(c.sql));
    expect(del?.bindings).toEqual([VALID_UUID, USER_B]);
  });
});

// ── splitTransaction (sum integrity — audit 2026-07-01 TXN-5) ────────────────
//
// The split editor disables save until the legs balance, but the server must
// not trust the client: legs that don't sum to the parent's absolute cents
// are rejected with the stable code `splits_sum_mismatch` BEFORE any write.
describe("splitTransaction — sum integrity", () => {
  it("rejects legs that do not sum to the parent amount, without writing", async () => {
    setupAuthUser();
    env.DB_LEDGER._stmt.first.mockResolvedValue({ amount_cents: 1000, user_id: VALID_UUID });

    const { splitTransaction } = await import("@/app/(app)/actions");
    const res = await splitTransaction(VALID_UUID, [
      { category_id: null, amount: "5.00", note: "" },
      { category_id: null, amount: "6.00", note: "" }, // 1100 ≠ 1000
    ]);
    expect(res).toMatchObject({ code: "splits_sum_mismatch" });
    expect((res as { error?: string }).error).toBeTruthy();

    // Guard fires before the delete+insert — no split writes happened.
    const coreSqls = env.DB_CORE.prepare.mock.calls.map((c) => c[0] as string);
    expect(coreSqls.some((s) => /transaction_splits/.test(s))).toBe(false);
  });

  it("accepts legs that sum exactly (odd-cent totals included)", async () => {
    setupAuthUser();
    env.DB_LEDGER._stmt.first.mockResolvedValue({ amount_cents: 1001, user_id: VALID_UUID });

    const { splitTransaction } = await import("@/app/(app)/actions");
    const res = await splitTransaction(VALID_UUID, [
      { category_id: null, amount: "5.01", note: "" },
      { category_id: null, amount: "5.00", note: "" },
    ]);
    expect(res).not.toHaveProperty("error");
  });

  it("compares against the ABSOLUTE parent amount for income rows", async () => {
    setupAuthUser();
    env.DB_LEDGER._stmt.first.mockResolvedValue({ amount_cents: -2000, user_id: VALID_UUID });

    const { splitTransaction } = await import("@/app/(app)/actions");
    const res = await splitTransaction(VALID_UUID, [
      { category_id: null, amount: "12.00", note: "" },
      { category_id: null, amount: "8.00", note: "" },
    ]);
    expect(res).not.toHaveProperty("error");
  });
});

// ── createTransaction (ownership guards — audit 2026-07-01 TXN-8) ────────────

describe("createTransaction — ownership guards", () => {
  const validTxn = {
    date: "2026-05-15",
    name: "Grocery Store",
    amount: "85.50",
    category_id: VALID_UUID,
    account_id: VALID_UUID,
    notes: "",
    is_income: false,
  };

  /** Route the DB_CORE ownership lookups per table. */
  function routeOwnership(accounts: { id: string }[], categories: { id: string }[]) {
    let lastSql = "";
    env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return env.DB_CORE._stmt; });
    env.DB_CORE._stmt.all.mockImplementation(async () => {
      if (/SELECT id FROM accounts WHERE id IN/.test(lastSql))   return { results: accounts,   meta: {}, success: true };
      if (/SELECT id FROM categories WHERE id IN/.test(lastSql)) return { results: categories, meta: {}, success: true };
      return { results: [], meta: {}, success: true };
    });
  }

  it("rejects an account outside the household scope with a stable code", async () => {
    setupAuthUser();
    routeOwnership([], [{ id: VALID_UUID }]);
    const { createTransaction } = await import("@/app/(app)/actions");
    const res = await createTransaction(validTxn);
    expect(res).toMatchObject({ code: "account_not_found" });
    // Nothing was inserted.
    const ledgerSqls = env.DB_LEDGER.prepare.mock.calls.map((c) => c[0] as string);
    expect(ledgerSqls.some((s) => /INSERT INTO transactions/.test(s))).toBe(false);
  });

  it("rejects a category outside the household scope with a stable code", async () => {
    setupAuthUser();
    routeOwnership([{ id: VALID_UUID }], []);
    const { createTransaction } = await import("@/app/(app)/actions");
    const res = await createTransaction(validTxn);
    expect(res).toMatchObject({ code: "category_not_found" });
  });

  it("accepts when both ids resolve in scope (and skips the category check when none picked)", async () => {
    setupAuthUser();
    routeOwnership([{ id: VALID_UUID }], []);
    const { createTransaction } = await import("@/app/(app)/actions");
    // category_id "" → no category chosen → the categories lookup is skipped.
    const res = await createTransaction({ ...validTxn, category_id: "" });
    expect(res).not.toHaveProperty("error");
  });
});

// ── importTransactions (canonical matcher + ownership — TXN-4 / TXN-8) ───────
//
// The CSV/OFX import path must use the SAME rule loader + 4-pass matcher as
// Plaid sync and "Apply rules" (lib/categories/match-rule.ts). A previous
// inline fork read raw pattern/match_type under user_id only — no
// pattern_normalized, no amount binding, no entity keys, no pass-through
// gating, no household rules.
describe("importTransactions — canonical matcher + ownership", () => {
  const CAT_STREAMING = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
  const CAT_GYM       = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";

  type RuleRow = {
    pattern: string; pattern_normalized: string | null; match_type: string;
    category_id: string; category_name: string; amount_cents: number | null;
    entity_id: string | null; counterparty_entity_id: string | null; created_at: string | null;
  };

  function wireCore(opts: {
    rules?: RuleRow[];
    accounts?: { id: string }[];
    categories?: { id: string }[];
    /** Response for ensureSystemCategories' 4-name lookup (the transfer-
     *  category fallback used by the CSV import hoisting test below). */
    systemCategories?: { id: string; name: string; kind: string }[];
  }) {
    let lastSql = "";
    env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return env.DB_CORE._stmt; });
    env.DB_CORE._stmt.all.mockImplementation(async () => {
      if (/SELECT id FROM accounts WHERE id IN/.test(lastSql)) {
        return { results: opts.accounts ?? [{ id: VALID_UUID }], meta: {}, success: true };
      }
      if (/SELECT id FROM categories WHERE id IN/.test(lastSql)) {
        return { results: opts.categories ?? [], meta: {}, success: true };
      }
      if (/FROM category_rules cr/.test(lastSql)) {
        return { results: opts.rules ?? [], meta: {}, success: true };
      }
      if (/SELECT id, name, kind FROM categories\s+WHERE user_id = \? AND name IN/.test(lastSql)) {
        return { results: opts.systemCategories ?? [], meta: {}, success: true };
      }
      return { results: [], meta: {}, success: true };
    });
  }

  /** Capture ledger prepare+bind pairs (the batched INSERTs). */
  function captureLedger() {
    const calls: { sql: string; bindings: unknown[] }[] = [];
    let last: { sql: string; bindings: unknown[] } = { sql: "", bindings: [] };
    env.DB_LEDGER.prepare.mockImplementation((sql: string) => {
      last = { sql, bindings: [] };
      return env.DB_LEDGER._stmt;
    });
    env.DB_LEDGER._stmt.bind.mockImplementation((...args: unknown[]) => {
      last.bindings = args;
      calls.push(last);
      return env.DB_LEDGER._stmt;
    });
    return calls;
  }

  const wideRule = (pattern: string, categoryId: string): RuleRow => ({
    pattern, pattern_normalized: pattern, match_type: "contains",
    category_id: categoryId, category_name: "X", amount_cents: null,
    entity_id: null, counterparty_entity_id: null, created_at: null,
  });

  it("loads rules via the canonical scope loader, not the legacy inline query", async () => {
    setupAuthUser();
    wireCore({ rules: [] });
    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toEqual({ imported: 1 });

    const coreSqls = env.DB_CORE.prepare.mock.calls.map((c) => c[0] as string);
    // Canonical loader: aliased category_rules + JOIN for category_name.
    expect(coreSqls.some((s) => /FROM category_rules cr/.test(s) && /JOIN categories c/.test(s))).toBe(true);
    // The old fork's raw query is gone.
    expect(coreSqls.some((s) => /SELECT id, pattern, match_type, category_id FROM category_rules/.test(s))).toBe(false);
  });

  it("applies merchant-wide rules but honors the payment-network gate (old fork blanket-matched VENMO)", async () => {
    setupAuthUser();
    wireCore({ rules: [wideRule("NETFLIX", CAT_STREAMING), wideRule("VENMO", CAT_STREAMING)] });
    const ledgerCalls = captureLedger();

    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID },
      { date: "2026-06-02", name: "VENMO",   amount: "20.00", is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toEqual({ imported: 2 });

    const inserts = ledgerCalls.filter((c) => /INSERT INTO transactions/.test(c.sql));
    expect(inserts).toHaveLength(2);
    // Bind order: id, user_id, account_id, date, name, merchant_name, amount, category.
    const byName = new Map(inserts.map((c) => [c.bindings[4], c.bindings]));
    expect(byName.get("NETFLIX")?.[7]).toBe(CAT_STREAMING);
    // A merchant-wide rule on a payment network must NOT blanket-match.
    expect(byName.get("VENMO")?.[7]).toBeNull();
  });

  it("binds exact-amount rules to the signed stored amount, like sync", async () => {
    setupAuthUser();
    const amountBound: RuleRow = {
      pattern: "GYM", pattern_normalized: "GYM", match_type: "exact",
      category_id: CAT_GYM, category_name: "Fitness", amount_cents: 999,
      entity_id: null, counterparty_entity_id: null, created_at: null,
    };
    wireCore({ rules: [amountBound] });
    const ledgerCalls = captureLedger();

    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "GYM", amount: "9.99",  is_income: false, account_id: VALID_UUID },
      { date: "2026-06-02", name: "GYM", amount: "19.99", is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toEqual({ imported: 2 });

    const inserts = ledgerCalls.filter((c) => /INSERT INTO transactions/.test(c.sql));
    const byAmount = new Map(inserts.map((c) => [c.bindings[6], c.bindings]));
    expect(byAmount.get(999)?.[7]).toBe(CAT_GYM);   // exact-cents hit
    expect(byAmount.get(1999)?.[7]).toBeNull();     // different amount → no match
  });

  it("explicit row category wins over rules", async () => {
    setupAuthUser();
    wireCore({ rules: [wideRule("NETFLIX", CAT_STREAMING)], categories: [{ id: CAT_GYM }] });
    const ledgerCalls = captureLedger();

    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID, category_id: CAT_GYM },
    ]);
    expect(res).toEqual({ imported: 1 });
    const insert = ledgerCalls.find((c) => /INSERT INTO transactions/.test(c.sql));
    expect(insert?.bindings[7]).toBe(CAT_GYM);
  });

  it("rejects rows referencing an account outside the household scope", async () => {
    setupAuthUser();
    wireCore({ accounts: [] });
    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toMatchObject({ code: "account_not_found" });
    const ledgerSqls = env.DB_LEDGER.prepare.mock.calls.map((c) => c[0] as string);
    expect(ledgerSqls.some((s) => /INSERT INTO transactions/.test(s))).toBe(false);
  });

  it("rejects rows referencing a category outside the household scope", async () => {
    setupAuthUser();
    wireCore({ accounts: [{ id: VALID_UUID }], categories: [] });
    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID, category_id: CAT_STREAMING },
    ]);
    expect(res).toMatchObject({ code: "category_not_found" });
  });

  // 2026-07-10 N+1 fix: the transfer-category fallback used to call
  // ensureSystemCategories (a 4-category SELECT, +INSERT on a fresh
  // account) once PER transfer-shaped row via resolveManualCategoryId. A
  // CSV full of "Transfer to X" rows meant one redundant lookup per row.
  it("resolves the transfer-category fallback ONCE for a batch of transfer-shaped rows, not once per row", async () => {
    setupAuthUser();
    const ACCOUNT_TRANSFER_ID = "ffffffff-ffff-4fff-8fff-ffffffffff01";
    wireCore({
      rules: [],
      systemCategories: [
        { id: "11111111-1111-4111-8111-111111111101", name: "Credit card payment", kind: "transfer" },
        { id: ACCOUNT_TRANSFER_ID,                     name: "Account transfer",    kind: "transfer" },
        { id: "11111111-1111-4111-8111-111111111102", name: "Interest paid",       kind: "interest" },
        { id: "11111111-1111-4111-8111-111111111103", name: "Card reward",         kind: "reward" },
      ],
    });
    const ledgerCalls = captureLedger();

    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "Transfer to Savings", amount: "100.00", is_income: false, account_id: VALID_UUID },
      { date: "2026-06-02", name: "ACH Transfer",        amount: "50.00",  is_income: false, account_id: VALID_UUID },
      { date: "2026-06-03", name: "Online Xfer",         amount: "25.00",  is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toEqual({ imported: 3 });

    // The 4-category system lookup ran ONCE for the whole import, never
    // once per transfer-shaped row.
    const systemCategoryCalls = env.DB_CORE.prepare.mock.calls.filter(
      ([sql]) => /SELECT id, name, kind FROM categories\s+WHERE user_id = \? AND name IN/.test(sql as string),
    );
    expect(systemCategoryCalls).toHaveLength(1);

    // Every transfer-shaped row still resolved to the Account transfer
    // category — the hoist didn't change the OUTCOME, only the call count.
    const inserts = ledgerCalls.filter((c) => /INSERT INTO transactions/.test(c.sql));
    expect(inserts).toHaveLength(3);
    for (const insert of inserts) {
      expect(insert.bindings[7]).toBe(ACCOUNT_TRANSFER_ID);
    }
  });

  it("does not call the transfer-category lookup at all when no row needs it", async () => {
    setupAuthUser();
    wireCore({ rules: [] });
    const { importTransactions } = await import("@/app/(app)/actions");
    const res = await importTransactions([
      { date: "2026-06-01", name: "NETFLIX", amount: "15.49", is_income: false, account_id: VALID_UUID },
      { date: "2026-06-02", name: "Grocery Store", amount: "42.10", is_income: false, account_id: VALID_UUID },
    ]);
    expect(res).toEqual({ imported: 2 });
    const systemCategoryCalls = env.DB_CORE.prepare.mock.calls.filter(
      ([sql]) => /SELECT id, name, kind FROM categories\s+WHERE user_id = \? AND name IN/.test(sql as string),
    );
    expect(systemCategoryCalls).toHaveLength(0);
  });
});
