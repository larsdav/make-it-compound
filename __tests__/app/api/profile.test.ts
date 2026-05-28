/**
 * GET / PATCH /api/profile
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
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
});

describe("GET /api/profile", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/profile/route");
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns the profile shape with camelCase keys + computed avatarUrl", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: USER_A, full_name: "Test User", role: "customer",
      household_size: 2, monthly_income_cents: 500_000,
      avatar_r2_key: "avatars/abc.webp",
      notification_prefs: '{"newsletter":true}',
      onboarding_completed_at: "2026-05-01T00:00:00Z",
      coach_connection_code: null,
      created_at: "2026-05-01T00:00:00Z",
      updated_at: "2026-05-15T00:00:00Z",
    });
    const { GET } = await import("@/app/api/profile/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { fullName: string; avatarUrl: string; email: string; notificationPrefs: Record<string, unknown> };
    expect(body.fullName).toBe("Test User");
    expect(body.avatarUrl).toBe("/api/r2/avatars/abc.webp");
    expect(body.email).toBe("a@test.com");
    expect(body.notificationPrefs).toEqual({ newsletter: true });
  });

  it("404 when no profile row", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const { GET } = await import("@/app/api/profile/route");
    const res = await GET();
    expect(res.status).toBe(404);
  });
});

describe("PATCH /api/profile", () => {
  it("400 on empty body", async () => {
    const { PATCH } = await import("@/app/api/profile/route");
    const res = await PATCH(new NextRequest("http://localhost/api/profile", {
      method: "PATCH", body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });

  it("updates and binds USER_A as the WHERE filter", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/profile/route");
    const res = await PATCH(new NextRequest("http://localhost/api/profile", {
      method: "PATCH", body: JSON.stringify({ fullName: "New Name" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(200);
    expect(env.DB_CORE._stmt.bind.mock.calls.at(-1)).toContain(USER_A);
  });
});
