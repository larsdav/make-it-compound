/**
 * GET /api/transactions, GET/PATCH /api/transactions/[id]
 *
 * Covers:
 *   - 401 when unauthenticated
 *   - happy path returns cursor-paginated rows
 *   - PATCH binds user_id from session (cross-user attempt → 404)
 *   - Bad input → 400
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

jest.mock("@/lib/audit", () => ({
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

// Control the household read scope (keep the pure `householdScopeSql` real) so
// we can drive both the solo path and a 2-member household.
const mockHouseholdScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return { ...actual, getHouseholdReadScope: (...a: unknown[]) => mockHouseholdScope(...a) };
});

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TXN_B  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const SOLO   = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
const SHARED = { userIds: [USER_A, USER_B], isShared: true, ownerId: USER_A, householdId: "hh-1" };

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  // Solo by default — existing tests assert the single-id `user_id IN (?)`.
  mockHouseholdScope.mockResolvedValue(SOLO);
  const stmt = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
});

describe("GET /api/transactions", () => {
  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions"));
    expect(res.status).toBe(401);
  });

  it("returns rows + nextCursor on happy path", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true,
      meta: {},
      results: [
        { id: "t1", user_id: USER_A, date: "2026-05-15", merchant_name: "Coffee", name: "Starbucks",
          amount_cents: 500, category_id: null, account_id: "acc1", notes: null,
          pending: 0, created_at: "2026-05-15T10:00:00Z" },
      ],
    });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=10"));
    expect(res.status).toBe(200);
    const body = await res.json() as { transactions: Array<{ merchantName: string }>; nextCursor: string | null };
    expect(body.transactions).toHaveLength(1);
    expect(body.transactions[0]!.merchantName).toBe("Coffee");
    expect(body.nextCursor).toBeNull();
  });

  it("400 for invalid query (bad limit)", async () => {
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=999"));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/transactions — cursor pagination", () => {
  const row = (date: string, id: string) => ({
    id, user_id: USER_A, date, merchant_name: null, name: "x", amount_cents: 100,
    category_id: null, account_id: "acc1", notes: null, pending: 0,
    merchant_logo_url: null, created_at: `${date}T00:00:00Z`, excluded_from_rate: 0,
  });

  it("emits nextCursor from the LAST RETURNED row when limit+1 rows come back", async () => {
    // limit=2, DB returns 3 rows (the route queries limit+1 to detect a next page).
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [row("2026-05-15", "t3"), row("2026-05-14", "t2"), row("2026-05-13", "t1")],
    });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=2"));
    const body = await res.json() as { transactions: Array<{ id: string }>; nextCursor: string | null };

    expect(body.transactions.map((t) => t.id)).toEqual(["t3", "t2"]);
    // Cursor is "<date>|<id>" of the last row the CLIENT received — not the peeked row.
    expect(body.nextCursor).toBe("2026-05-14|t2");
  });

  it("returns nextCursor:null when exactly limit rows exist (no phantom page)", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [row("2026-05-15", "t2"), row("2026-05-14", "t1")],
    });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=2"));
    const body = await res.json() as { transactions: unknown[]; nextCursor: string | null };
    expect(body.transactions).toHaveLength(2);
    expect(body.nextCursor).toBeNull();
  });

  it("translates the cursor into a keyset WHERE on (date, id) — never OFFSET", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const { GET } = await import("@/app/api/transactions/route");
    await GET(new NextRequest("http://localhost/api/transactions?limit=10&cursor=2026-05-14%7Ct2"));

    const sql = env.DB_LEDGER.prepare.mock.calls.at(-1)![0] as string;
    expect(sql).toContain("(date < ? OR (date = ? AND id < ?))");
    expect(sql).not.toMatch(/OFFSET/i);
    expect(sql).toContain("ORDER BY date DESC, id DESC");

    const binds = env.DB_LEDGER._stmt.bind.mock.calls.at(-1)!;
    // user_id leads (composite index), then the keyset triple, then limit+1.
    expect(binds[0]).toBe(USER_A);
    expect(binds.slice(1, 4)).toEqual(["2026-05-14", "2026-05-14", "t2"]);
    expect(binds.at(-1)).toBe(11);
  });

  it("400 for a malformed cursor (missing the id half)", async () => {
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?cursor=2026-05-14"));
    expect(res.status).toBe(400);
  });

  it("scopes the query to the household read scope (solo user = self only), even with every filter set", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const { GET } = await import("@/app/api/transactions/route");
    const ACC = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await GET(new NextRequest(
      `http://localhost/api/transactions?from=2026-01-01&to=2026-06-01&account_id=${ACC}&category_id=uncategorized`,
    ));
    const sql = env.DB_LEDGER.prepare.mock.calls.at(-1)![0] as string;
    // Reads now expand to the household (user_id IN (...)); a solo user (no
    // household in the mock DB_CORE) collapses to a single-id IN clause whose
    // only bind is the session user — so cross-user leakage is still impossible.
    expect(sql).toContain("user_id IN (?)");
    const binds = env.DB_LEDGER._stmt.bind.mock.calls.at(-1)!;
    expect(binds[0]).toBe(USER_A);
  });
});

describe("GET /api/transactions — household sharing", () => {
  it("unions across members and attaches `owner` to a sibling's row only", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    // The list returns one of the caller's rows and one of USER_B's.
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { id: "mine", user_id: USER_A, date: "2026-05-15", merchant_name: "Coffee", name: "Coffee",
          amount_cents: 500, category_id: null, account_id: "acc1", notes: null, pending: 0,
          merchant_logo_url: null, created_at: "2026-05-15T10:00:00Z", excluded_from_rate: 0, is_manual: 0 },
        { id: "theirs", user_id: USER_B, date: "2026-05-14", merchant_name: "Lunch", name: "Lunch",
          amount_cents: 1200, category_id: null, account_id: "acc2", notes: null, pending: 0,
          merchant_logo_url: null, created_at: "2026-05-14T10:00:00Z", excluded_from_rate: 0, is_manual: 0 },
      ],
    });
    // Member-profile lookup (DB_CORE) resolves USER_B's display name.
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: USER_B, full_name: "Bob Partner", avatar_r2_key: null }],
    });

    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=50"));
    expect(res.status).toBe(200);

    // The main query unions both members.
    const mainSql = env.DB_LEDGER.prepare.mock.calls
      .map((c) => c[0] as string)
      .find((s) => /FROM transactions\s+WHERE/.test(s) && /ORDER BY date DESC/.test(s))!;
    expect(mainSql).toContain("user_id IN (?,?)");

    const body = await res.json() as {
      transactions: { id: string; owner?: { id: string; name: string; avatarUrl: string | null } | null }[];
    };
    const mine   = body.transactions.find((t) => t.id === "mine")!;
    const theirs = body.transactions.find((t) => t.id === "theirs")!;
    // Own row: no attribution chip.
    expect(mine.owner ?? null).toBeNull();
    // Sibling's row: attribution chip with the resolved name.
    expect(theirs.owner).toEqual({ id: USER_B, name: "Bob Partner", avatarUrl: null });
  });
});

describe("PATCH /api/transactions/[id]", () => {
  it("404 when no row matches user_id (cross-user attempt)", async () => {
    // Simulate "row belongs to another user" — UPDATE affects 0 rows.
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ notes: "stolen" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    expect(res.status).toBe(404);
  });

  it("binds session user_id (not the request body) on UPDATE", async () => {
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    env.DB_LEDGER._stmt.first.mockResolvedValue({
      id: TXN_B, date: "2026-05-15", merchant_name: null, name: "x",
      amount_cents: 100, category_id: null, account_id: "acc1", notes: "ok",
      pending: 0, created_at: "2026-05-15T10:00:00Z",
    });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ notes: "ok" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    // Verify USER_A was bound — never the txn id alone, never a body-supplied user.
    const lastBind = env.DB_LEDGER._stmt.bind.mock.calls.at(-1) ?? [];
    expect(lastBind).toContain(USER_A);
  });

  it("stamps category_source='user' + ai_confidence='high' when assigning a category (web parity)", async () => {
    const CAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ categoryId: CAT }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    const updateSql = env.DB_LEDGER.prepare.mock.calls
      .map((c) => c[0] as string)
      .find((s) => /UPDATE transactions SET/.test(s)) ?? "";
    // Must mirror the Server Action so a later AI sync can't overwrite the choice.
    expect(updateSql).toMatch(/ai_confidence = CASE WHEN \? IS NOT NULL THEN 'high'/);
    expect(updateSql).toMatch(/category_source = CASE WHEN \? IS NOT NULL THEN 'user'/);
    // categoryId is bound three times (category_id + the two CASE guards) on
    // the UPDATE call (a separate SELECT-back binds only id + user_id).
    const updateBind = env.DB_LEDGER._stmt.bind.mock.calls
      .find((c: unknown[]) => c.filter((b: unknown) => b === CAT).length === 3);
    expect(updateBind).toBeDefined();
  });

  it("400 for empty body", async () => {
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({}),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    expect(res.status).toBe(400);
  });

  it("400 for malformed id", async () => {
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/not-a-uuid", {
        method: "PATCH",
        body: JSON.stringify({ notes: "x" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(res.status).toBe(400);
  });
});
