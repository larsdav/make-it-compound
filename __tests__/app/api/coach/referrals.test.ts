/**
 * GET /api/coach/referrals — auth + role gate for the coach-refers-coach
 * share surface (REST mirror of /coach/settings?tab=refer):
 *
 *   • unauthenticated → 401 `unauthorized`
 *   • authed non-coach → 403 (coach-own data; same role gate as
 *     GET /api/coach/clients), stats helper never called
 *   • coach (and admin) → 200 with the /r/coach/<code> link + stats
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

const mockGetStats = jest.fn();
jest.mock("@/lib/coach/referrals", () => ({
  getCoachReferralStats: (...args: unknown[]) => mockGetStats(...args),
}));

import { GET } from "@/app/api/coach/referrals/route";

const COACH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: COACH, email: "coach@test.com" });
  const stmt = env.DB_CORE._stmt;
  stmt.first.mockReset();
  stmt.first.mockResolvedValue(null);
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  mockGetStats.mockResolvedValue({
    code: "ABCDEFGH", pendingCount: 2, rewardedCount: 1, rewardedThisYear: 1, cap: 12,
  });
});

describe("GET /api/coach/referrals", () => {
  it("401 unauthorized when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("unauthorized");
    expect(mockGetStats).not.toHaveBeenCalled();
  });

  it("403 for an authed non-coach (role gate)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ role: "customer" });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetStats).not.toHaveBeenCalled();
  });

  it("403 when the profile row is missing", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetStats).not.toHaveBeenCalled();
  });

  it("200 with the /r/coach/<code> URL + stats for a coach", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ role: "coach" });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { code: string; url: string; cap: number };
    expect(body.code).toBe("ABCDEFGH");
    expect(body.url).toMatch(/\/r\/coach\/ABCDEFGH$/);
    expect(body).toMatchObject({ pendingCount: 2, rewardedCount: 1, rewardedThisYear: 1, cap: 12 });
    expect(mockGetStats).toHaveBeenCalledWith(env, COACH);
  });

  it("200 for the admin role (same allowance as the other coach routes)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ role: "admin" });
    const res = await GET();
    expect(res.status).toBe(200);
  });

  it("500 (never a leaked error) when the stats helper throws", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ role: "coach" });
    mockGetStats.mockRejectedValueOnce(new Error("D1 down"));
    const res = await GET();
    expect(res.status).toBe(500);
  });
});
