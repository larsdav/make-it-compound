/**
 * txn-server fix group — server-side guards on the single-row + bulk
 * transaction write paths.
 *
 *   #20  `excluded_from_rate` is EXPENSE-ONLY (spec
 *        transactions-and-categorization.md — "the flag is expense-only
 *        (income can't be marked)"). The bulk helper already enforced
 *        `amount_cents > 0`; the two single-row writers did not. Both now guard
 *        the FLAG with a per-column `CASE WHEN amount_cents > 0` (not a WHERE
 *        filter) so:
 *          - a combined category/note edit on an income row still lands, and
 *          - an in-scope income row still matches (updated_at bumps) and so
 *            never trips the 0-changes cross-household anomaly signal.
 *          • setTransactionExcludedFromRate  (Server Action, web)
 *          • PATCH /api/transactions/[id]     (REST mirror, mobile)
 *
 *   #21  bulkUpdateTransactionCategory must NOT learn a blanket entity rule for
 *        everything-store merchants (Amazon/eBay/Etsy/Walmart/Target), mirroring
 *        the single-row learner (lib/mutations/category-rule-learn.ts:77) — one
 *        "Amazon → Groceries" correction would mislabel every future Amazon
 *        order. The single-row category assignment still sticks; only the rule
 *        generalization is suppressed.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  waitUntil:   (_p: Promise<unknown>) => { /* no-op in tests */ },
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: mockGetUser } }),
}));

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));
jest.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect:" + u); } }));

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => auditMock(...a) }));

const invalidateRecurringMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...a: unknown[]) => invalidateRecurringMock(...a),
}));

const anomalyMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: (...a: unknown[]) => anomalyMock(...a),
}));

// Keep the pure `householdScopeSql` real; drive the read scope + key directly so
// every test runs the solo path (`user_id IN (?)`, byte-identical to `user_id = ?`).
const mockHouseholdScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return {
    ...actual,
    getHouseholdReadScope: (...a: unknown[]) => mockHouseholdScope(...a),
    // getHouseholdKey normally derives the id from getHouseholdReadScope; short
    // it to the mocked scope so it never issues a real profiles/KV lookup.
    getHouseholdKey: async (...a: unknown[]) => {
      const scope = await mockHouseholdScope(...a);
      return { householdId: scope.householdId };
    },
  };
});

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TX     = "11111111-1111-4111-8111-111111111111";
const CAT    = "33333333-3333-4333-8333-333333333333";
const SOLO   = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };

type Call = { db: "ledger" | "core"; sql: string; bindings: unknown[] };
const calls: Call[] = [];

/** Capture every prepare()+bind() on a mock db, tagging which binding it hit. */
function wireCapture(db: ReturnType<typeof createMockEnv>["DB_LEDGER"], label: "ledger" | "core") {
  const stmt = db._stmt;
  let last: Call = { db: label, sql: "", bindings: [] };
  db.prepare.mockImplementation((sql: string) => {
    last = { db: label, sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    last.bindings = args;
    calls.push(last);
    return stmt;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  mockHouseholdScope.mockResolvedValue(SOLO);

  wireCapture(env.DB_LEDGER, "ledger");
  wireCapture(env.DB_CORE, "core");

  // Sensible defaults; individual tests override per statement kind.
  env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_LEDGER._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  env.DB_LEDGER._stmt.first.mockResolvedValue(null);
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE._stmt.first.mockResolvedValue(null);
  env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
});

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/transactions/" + TX, {
    method:  "PATCH",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

// A synced income row (amount_cents < 0). Shape mirrors the route's TransactionRow.
const INCOME_ROW = {
  id: TX, user_id: USER_A, date: "2026-05-20", merchant_name: "ACME PAYROLL", name: "ACME PAYROLL",
  amount_cents: -400000, category_id: null, account_id: "22222222-2222-4222-8222-222222222222",
  notes: null, pending: 0, merchant_logo_url: null, created_at: "2026-05-20T00:00:00Z",
  excluded_from_rate: 0, is_manual: 0,
};

// ── #20 REST mirror: PATCH /api/transactions/[id] ────────────────────────────

describe("PATCH /api/transactions/[id] — excluded_from_rate is expense-only", () => {
  it("guards the flag with a per-column CASE (amount_cents > 0), never a WHERE filter", async () => {
    // Follow-up SELECT returns the (unchanged) income row so the handler 200s.
    env.DB_LEDGER._stmt.first.mockResolvedValue(INCOME_ROW);
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(patchReq({ excludedFromRate: true }), { params: Promise.resolve({ id: TX }) });
    expect(res.status).toBe(200);

    const upd = calls.find((c) => /UPDATE transactions SET/.test(c.sql))!;
    expect(upd).toBeDefined();
    // The FLAG is CASE-guarded so income rows are protected...
    expect(upd.sql).toMatch(/excluded_from_rate = CASE WHEN amount_cents > 0 THEN \? ELSE excluded_from_rate END/);
    // ...and NOT via a WHERE filter (which would wrongly drop combined edits).
    expect(upd.sql).not.toMatch(/WHERE[\s\S]*amount_cents > 0/);
    // The income row is returned with the flag STILL false — the server refused it.
    const body = await res.json() as { excludedFromRate: boolean };
    expect(body.excludedFromRate).toBe(false);
  });

  it("keeps a combined category edit on the SAME UPDATE (category lands, only the flag is guarded)", async () => {
    env.DB_LEDGER._stmt.first.mockResolvedValue({ ...INCOME_ROW, category_id: CAT });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      patchReq({ categoryId: CAT, excludedFromRate: true }),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    const upd = calls.find((c) => /UPDATE transactions SET/.test(c.sql))!;
    // category_id is set unconditionally (valid on income); the flag stays CASE-guarded.
    expect(upd.sql).toMatch(/category_id = \?/);
    expect(upd.sql).toMatch(/excluded_from_rate = CASE WHEN amount_cents > 0 THEN \?/);
  });
});

// ── #20 web: setTransactionExcludedFromRate Server Action ────────────────────

describe("setTransactionExcludedFromRate — expense-only CASE guard", () => {
  it("marks a spend row via a per-column CASE (amount_cents > 0)", async () => {
    const { setTransactionExcludedFromRate } = await import("@/app/(app)/_actions/transactions");
    const result = await setTransactionExcludedFromRate(TX, true);
    expect(result).not.toHaveProperty("error");

    const upd = calls.find((c) => c.db === "ledger" && /UPDATE transactions SET/.test(c.sql))!;
    expect(upd.sql).toMatch(/excluded_from_rate = CASE WHEN amount_cents > 0 THEN \? ELSE excluded_from_rate END/);
    // The flag value binds first (1 to set), then id + scope binds.
    expect(upd.bindings[0]).toBe(1);
    expect(upd.bindings).toContain(TX);
    // A matched row never trips the cross-household anomaly signal.
    expect(anomalyMock).not.toHaveBeenCalled();
  });

  it("binds 0 when clearing the flag", async () => {
    const { setTransactionExcludedFromRate } = await import("@/app/(app)/_actions/transactions");
    await setTransactionExcludedFromRate(TX, false);
    const upd = calls.find((c) => c.db === "ledger" && /UPDATE transactions SET/.test(c.sql))!;
    expect(upd.bindings[0]).toBe(0);
  });

  it("still 404s + fires the anomaly signal when 0 rows match (genuine out-of-scope probe)", async () => {
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { setTransactionExcludedFromRate } = await import("@/app/(app)/_actions/transactions");
    const result = await setTransactionExcludedFromRate(TX, true);
    expect(result).toEqual({ error: "Transaction not found." });
    expect(anomalyMock).toHaveBeenCalledWith(expect.objectContaining({
      requestingUserId: USER_A,
      targetResourceId: TX,
      resourceType:     "transaction",
    }));
  });
});

// ── #21 web: bulkUpdateTransactionCategory everything-store rule skip ─────────

describe("bulkUpdateTransactionCategory — no blanket rule for everything-stores", () => {
  const AMAZON_ENTITY = "ent-amazon";
  const COFFEE_ENTITY = "ent-coffee";
  const IDS = [TX, "22222222-2222-4222-8222-222222222222"];

  function stubDistinctEntities() {
    // The distinct-entity SELECT is the only ledger `.all()` in this path.
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { merchant_entity_id: AMAZON_ENTITY, counterparty_entity_id: null, merchant_label: "AMAZON" },
        { merchant_entity_id: COFFEE_ENTITY, counterparty_entity_id: null, merchant_label: "Joe's Coffee Bar" },
      ],
    });
  }

  it("fetches a representative merchant label per entity (GROUP BY, not bare DISTINCT)", async () => {
    stubDistinctEntities();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/_actions/transactions");
    await bulkUpdateTransactionCategory(IDS, CAT);
    const sel = calls.find((c) => c.db === "ledger" && /merchant_entity_id/.test(c.sql) && /GROUP BY/.test(c.sql))!;
    expect(sel).toBeDefined();
    expect(sel.sql).toMatch(/MIN\(COALESCE\(merchant_name, name\)\) AS merchant_label/);
  });

  it("skips the Amazon entity rule but still writes the single-category one (rules_written = 1)", async () => {
    stubDistinctEntities();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/_actions/transactions");
    const result = await bulkUpdateTransactionCategory(IDS, CAT);
    expect(result).toEqual({ rules_written: 1 });

    const ruleInserts = calls.filter(
      (c) => c.db === "core" && /INSERT INTO category_rules/.test(c.sql),
    );
    // Exactly one rule written — for the coffee shop, never for Amazon.
    expect(ruleInserts).toHaveLength(1);
    const boundEntities = ruleInserts.flatMap((c) => c.bindings);
    expect(boundEntities).toContain(COFFEE_ENTITY);
    expect(boundEntities).not.toContain(AMAZON_ENTITY);
  });

  it("still applies the category to the rows (the UPDATE runs before rule learning)", async () => {
    stubDistinctEntities();
    const { bulkUpdateTransactionCategory } = await import("@/app/(app)/_actions/transactions");
    await bulkUpdateTransactionCategory(IDS, CAT);
    const upd = calls.find((c) => c.db === "ledger" && /UPDATE transactions SET category_id/.test(c.sql))!;
    expect(upd).toBeDefined();
    expect(upd.bindings).toContain(CAT);
  });
});
