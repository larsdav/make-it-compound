/**
 * GET /api/coaches/directory — entitlement gate + directory listing.
 *
 * 2026-07-10 perf fix: the gate used to call the deliberately-uncached
 * isEntitledToApp (4-5 D1 reads) on EVERY request. It now goes through the
 * same 5-min KV gate cache middleware.ts reads/warms (getCachedGateRows,
 * falling back to D1 + backfilling on a miss). Tests under test:
 *
 *   1. 401 unauthenticated.
 *   2. Gate cache HIT, allowing → 200, no gate-related D1 reads.
 *   3. Gate cache HIT, denying, non-admin → 403 "Active subscription required".
 *   4. Gate cache MISS, D1 fallback allows (active own sub) → 200, backfills KV.
 *   5. Gate cache MISS, D1 fallback denies, founder-admin bypass → 200.
 *   6. Gate cache MISS, D1 fallback denies, non-admin → 403 (unchanged body).
 *   7. The 10-min directory-page KV cache still short-circuits the coach D1
 *      query when present (gate check still ran first).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...args: unknown[]) => mockApiUser(...args),
}));

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = { id: USER_ID, email: "user@test.com" };

/** Dispatches env.DB_CORE.prepare().bind().first()/.all() by SQL substring —
 *  mirrors the pattern in __tests__/middleware/middleware.test.ts, since this
 *  route (like middleware) issues several differently-shaped queries against
 *  the SAME shared mock D1 instance. */
function wireDb(opts: {
  ownSub?:        unknown;
  coachSub?:      unknown;
  profile?:       unknown;
  ownerSub?:      unknown;
  seat?:          unknown;
  coachRows?:     unknown[];
}) {
  const stmt = {
    _sql: "" as string,
    bind: jest.fn(),
    first: jest.fn(async function (this: { _sql: string }) {
      const sql = this._sql;
      if (sql.includes("FROM sponsored_seats"))              return opts.seat ?? null;
      if (sql.includes("FROM households"))                   return opts.ownerSub ?? null;
      if (sql.includes("FROM coach_subscriptions"))           return opts.coachSub ?? null;
      if (sql.includes("FROM profiles"))                      return opts.profile ?? null;
      if (sql.includes("FROM subscriptions"))                 return opts.ownSub ?? null;
      return null;
    }),
    all: jest.fn(async () => ({ results: opts.coachRows ?? [] })),
  };
  stmt.bind = jest.fn().mockReturnValue(stmt);
  env.DB_CORE.prepare = jest.fn((sql: string) => {
    stmt._sql = sql;
    return stmt;
  });
  return stmt;
}

function makeReq(url = "http://localhost/api/coaches/directory") {
  const { NextRequest } = jest.requireActual("next/server");
  return new NextRequest(url);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockApiUser.mockResolvedValue(USER);
  env.KV_CACHE.get    = jest.fn().mockResolvedValue(null);
  env.KV_CACHE.put    = jest.fn().mockResolvedValue(undefined);
  env.KV_CACHE.delete = jest.fn().mockResolvedValue(undefined);
  delete process.env.ADMIN_EMAIL;
  wireDb({});
});

describe("GET /api/coaches/directory", () => {
  it("401s when unauthenticated", async () => {
    mockApiUser.mockResolvedValue(null);
    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());
    expect(res.status).toBe(401);
  });

  it("gate cache HIT (allow) → 200, no gate-related D1 reads", async () => {
    env.KV_CACHE.get = jest.fn().mockImplementation(async (key: string) => {
      if (key.startsWith("sub-gate:")) {
        return JSON.stringify({ sub: { status: "active", trial_ends_at: null } });
      }
      return null; // directory-page cache miss → falls through to the D1 coach list
    });
    wireDb({ coachRows: [] });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(200);
    // The gate resolved entirely from KV — prepare() should only have been
    // called for the coach-list query, never for subscriptions/coach_subscriptions/
    // households/sponsored_seats.
    const gateSqlCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls
      .map(([sql]: [string]) => sql)
      .filter((sql: string) => /subscriptions|households|sponsored_seats/.test(sql));
    expect(gateSqlCalls).toHaveLength(0);
  });

  it("gate cache HIT (deny), non-admin → 403 with the exact prior body/copy", async () => {
    env.KV_CACHE.get = jest.fn().mockImplementation(async (key: string) => {
      if (key.startsWith("sub-gate:")) {
        return JSON.stringify({ sub: { status: "cancelled", trial_ends_at: null } });
      }
      return null;
    });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Active subscription required", code: "forbidden" });
  });

  it("gate cache MISS, D1 fallback allows (active own sub) → 200, backfills the gate cache", async () => {
    wireDb({ ownSub: { status: "active", trial_ends_at: null, current_period_ends_at: null, plan_tier: "base" }, coachRows: [] });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(200);
    const putCalls = (env.KV_CACHE.put as jest.Mock).mock.calls;
    const gatePut = putCalls.find(([key]: [string]) => key.startsWith("sub-gate:"));
    expect(gatePut).toBeDefined();
    const written = JSON.parse(gatePut![1]);
    expect(written.sub.status).toBe("active");
  });

  it("gate cache MISS, D1 fallback denies, founder-admin bypass → 200", async () => {
    process.env.ADMIN_EMAIL = USER.email;
    wireDb({
      ownSub:  { status: "cancelled", trial_ends_at: null, current_period_ends_at: null, plan_tier: "base" },
      profile: { role: "admin", email: USER.email },
      coachRows: [],
    });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(200);
  });

  it("gate cache MISS, D1 fallback denies, non-admin → 403 (unchanged body)", async () => {
    wireDb({ ownSub: { status: "cancelled", trial_ends_at: null, current_period_ends_at: null, plan_tier: "base" } });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Active subscription required", code: "forbidden" });
  });

  it("an allowed caller still gets served from the 10-min directory-page cache without a coach D1 scan", async () => {
    env.KV_CACHE.get = jest.fn().mockImplementation(async (key: string) => {
      if (key.startsWith("sub-gate:")) {
        return JSON.stringify({ sub: { status: "active", trial_ends_at: null } });
      }
      if (key.startsWith("coach-directory:")) {
        return JSON.stringify({ coaches: [{ id: "c1", firstName: "Jane", lastInitial: "D" }], nextCursor: null });
      }
      return null;
    });

    const { GET } = await import("@/app/api/coaches/directory/route");
    const res = await GET(makeReq());

    expect(res.status).toBe(200);
    const json = await res.json() as { coaches: unknown[] };
    expect(json.coaches).toHaveLength(1);
    // The coach-list SQL (SELECT ... FROM coach_profiles) never ran.
    const coachListCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls
      .filter(([sql]: [string]) => sql.includes("FROM coach_profiles"));
    expect(coachListCalls).toHaveLength(0);
  });
});
