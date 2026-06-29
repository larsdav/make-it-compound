/**
 * PATCH /api/categories/[categoryId]
 *
 * Mobile parity for updateCategory + archiveCategory.
 *
 *   1. 401 unauthenticated
 *   2. 400 on bad uuid, malformed body, empty patch
 *   3. Rename → UPDATE touches only `name`
 *   4. archived:true → sets is_archived = 1
 *   5. Multi-field patch sets all touched columns + nothing else
 *   6. 404 + anomaly signal on no-match
 *   7. Color regex enforced (#RRGGBB)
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

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...args: unknown[]) => auditMock(...args) }));

const invalidateMock = jest.fn().mockResolvedValue(undefined);
const invalidateHouseholdMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: (...args: unknown[]) => invalidateMock(...args),
  invalidateCategoriesForHousehold: (...args: unknown[]) => invalidateHouseholdMock(...args),
}));

const getHouseholdKeyMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...args: unknown[]) => getHouseholdKeyMock(...args),
}));

const invalidateDashAggMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/dashboard-agg-cache", () => ({
  invalidateDashboardAggCaches: (...args: unknown[]) => invalidateDashAggMock(...args),
}));

const anomalyMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: (...args: unknown[]) => anomalyMock(...args),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT    = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const HH     = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  // Default: solo user (no household) — household-shared cases set this per-test.
  getHouseholdKeyMock.mockResolvedValue({ householdId: null });

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/categories/" + CAT, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

describe("PATCH /api/categories/[categoryId]", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ name: "x" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(401);
  });

  it("400 on bad uuid", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ name: "x" }),
      { params: Promise.resolve({ categoryId: "not-a-uuid" }) },
    );
    expect(res.status).toBe(400);
  });

  it("400 on empty body (zod refine requires at least one field)", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({}),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(400);
  });

  it("400 on invalid color (not #RRGGBB)", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ color: "red" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(400);
  });

  it("rename-only → UPDATE touches only `name`", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ name: "Groceries v2" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/UPDATE categories SET name = \?/);
    expect(calls[0]!.sql).not.toMatch(/is_archived = /);
    expect(calls[0]!.sql).not.toMatch(/color = /);
    // bindings: name, id, user_id, householdId (null for a solo user)
    expect(calls[0]!.bindings).toEqual(["Groceries v2", CAT, USER_A, null]);
  });

  it("archived:true sets is_archived=1 and audits as op:archive", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ archived: true }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/is_archived = \?/);
    expect(calls[0]!.bindings[0]).toBe(1);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ op: "archive" }),
    }));
  });

  it("archived:false (unarchive) sets is_archived=0 + audits op:unarchive", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    await PATCH(
      patchReq({ archived: false }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(calls[0]!.bindings[0]).toBe(0);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ op: "unarchive" }),
    }));
  });

  it("multi-field patch updates exactly the touched columns", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    await PATCH(
      patchReq({ name: "Food", color: "#10B981", isIncome: false }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(calls[0]!.sql).toMatch(/name = \?/);
    expect(calls[0]!.sql).toMatch(/color = \?/);
    expect(calls[0]!.sql).toMatch(/is_income = \?/);
    expect(calls[0]!.sql).not.toMatch(/is_archived = /);
    expect(calls[0]!.sql).not.toMatch(/icon = /);
    // Last three bindings: (id, user_id, householdId)
    const b = calls[0]!.bindings;
    expect(b[b.length - 3]).toBe(CAT);
    expect(b[b.length - 2]).toBe(USER_A);
    expect(b[b.length - 1]).toBeNull();
  });

  it("household member edits a shared category: WHERE allows household_id + busts every member", async () => {
    getHouseholdKeyMock.mockResolvedValue({ householdId: HH });
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ name: "Shared Groceries" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(200);
    // WHERE widened so a member can edit a household-owned category (not just
    // their own rows) — this is also what stops the false anomaly on no-match.
    expect(calls[0]!.sql).toMatch(/household_id = \?/);
    expect(calls[0]!.bindings).toEqual(["Shared Groceries", CAT, USER_A, HH]);
    // All members' caches busted, not just the editor's.
    expect(invalidateHouseholdMock).toHaveBeenCalledWith(HH, env);
    expect(invalidateMock).not.toHaveBeenCalled();
  });

  // CACHE-1 regression (2026-06-29): a `kind` change alters the transfer
  // exclusion baked into the cached dashboard cashflow aggregate, which the
  // categories-cache bust does NOT cover.
  it("busts the dashboard-agg cache when `kind` changes", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ kind: "transfer" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/kind = \?/);
    expect(invalidateDashAggMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("does NOT bust the dashboard-agg cache on a name-only edit", async () => {
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    await PATCH(
      patchReq({ name: "Just a rename" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(invalidateDashAggMock).not.toHaveBeenCalled();
  });

  it("404 + anomaly on no-match", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/categories/[categoryId]/route");
    const res = await PATCH(
      patchReq({ name: "x" }),
      { params: Promise.resolve({ categoryId: CAT }) },
    );
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalledWith(expect.objectContaining({
      requestingUserId: USER_A,
      targetResourceId: CAT,
      resourceType:     "category",
    }));
    expect(invalidateMock).not.toHaveBeenCalled();
  });
});
