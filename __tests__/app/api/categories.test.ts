/**
 * GET /api/categories  — list user categories (active + archived)
 * POST /api/categories — create a new category
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: jest.fn().mockResolvedValue(undefined),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const CAT_ROW = {
  id:          "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
  name:        "Groceries",
  icon:        "🛒",
  is_income:   0,
  kind:        "expense",
  flow_role:   null,
  tax_line:    null,
  is_archived: 0,
  created_at:  "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
});

describe("GET /api/categories", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories"));
    expect(res.status).toBe(401);
  });

  it("returns active categories only by default", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [CAT_ROW],
    });
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories"));
    expect(res.status).toBe(200);
    const body = await res.json() as { categories: Array<{ id: string; name: string; isIncome: boolean; archivedAt: string | null }> };
    expect(body.categories).toHaveLength(1);
    expect(body.categories[0]!.name).toBe("Groceries");
    expect(body.categories[0]!.isIncome).toBe(false);
    expect(body.categories[0]!.archivedAt).toBeNull();
  });

  it("serializes is_income=1 as isIncome:true", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ ...CAT_ROW, id: "inc-cat", name: "Salary", is_income: 1, kind: "income" }],
    });
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories"));
    const body = await res.json() as { categories: Array<{ isIncome: boolean }> };
    expect(body.categories[0]!.isIncome).toBe(true);
  });

  it("serializes archived category with archivedAt = created_at (non-null)", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ ...CAT_ROW, is_archived: 1 }],
    });
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories?includeArchived=1"));
    const body = await res.json() as { categories: Array<{ archivedAt: string | null }> };
    expect(body.categories[0]!.archivedAt).toBe(CAT_ROW.created_at);
  });

  it("returns empty array when user has no categories", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories"));
    expect(res.status).toBe(200);
    const body = await res.json() as { categories: unknown[] };
    expect(body.categories).toEqual([]);
  });

  it("includeArchived=1 does not filter out archived rows from the response", async () => {
    // The SQL in the route conditionally appends "AND is_archived = 0".
    // When includeArchived=1, the archived row is included in the results
    // the mock returns. Verify the route passes it through unchanged.
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        CAT_ROW,
        { ...CAT_ROW, id: "arch-cat", name: "Old Category", is_archived: 1 },
      ],
    });
    const { GET } = await import("@/app/api/categories/route");
    const res = await GET(new NextRequest("http://localhost/api/categories?includeArchived=1"));
    const body = await res.json() as { categories: unknown[] };
    expect(body.categories).toHaveLength(2);
  });
});

describe("POST /api/categories", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(new NextRequest("http://localhost/api/categories", {
      method: "POST",
      body: JSON.stringify({ name: "Test" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(401);
  });

  it("400 when name is missing", async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(new NextRequest("http://localhost/api/categories", {
      method: "POST",
      body: JSON.stringify({ icon: "🎯" }), // no name
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body).toHaveProperty("error");
  });

  it("400 when body is not valid JSON", async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(new NextRequest("http://localhost/api/categories", {
      method: "POST",
      body: "bad-json",
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });

  it("201 and returns id on valid category creation", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(new NextRequest("http://localhost/api/categories", {
      method: "POST",
      body: JSON.stringify({ name: "Travel", icon: "✈️", color: "#2196F3", kind: "expense" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string };
    expect(typeof body.id).toBe("string");
  });
});
