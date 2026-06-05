/**
 * GET  /api/wins/latest  — returns this week's win + dismissal state
 * DELETE /api/wins/latest — marks win dismissed in KV
 */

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

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn().mockResolvedValue({
    userIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    householdId: null,
  }),
  getHouseholdKey:     jest.fn().mockResolvedValue({ householdId: null }),
  householdScopeSql:   jest.fn().mockReturnValue({ whereClause: "user_id = ?", binds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }),
  sharedResourceWhere: jest.fn().mockReturnValue({ sql: "user_id = ?", binds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }),
}));

// Import once — resetModules breaks mock wiring on dynamic imports
import { GET, DELETE } from "@/app/api/wins/latest/route";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
});

describe("GET /api/wins/latest", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns win:null and dismissed:false when no win this week and not dismissed", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { win: unknown; dismissed: boolean };
    expect(body.win).toBeNull();
    expect(body.dismissed).toBe(false);
  });

  it("returns the win payload when a win row exists for this week", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      win_type:      "savings",
      win_title:     "Spending less than last month",
      win_narrative: "You saved $200 vs last month.",
      week_start:    "2026-06-02",
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as {
      win: { winType: string; winTitle: string; winNarrative: string } | null;
      dismissed: boolean;
    };
    expect(body.win).not.toBeNull();
    expect(body.win!.winType).toBe("savings");
    expect(body.win!.winTitle).toBe("Spending less than last month");
    expect(body.dismissed).toBe(false);
  });

  it("returns dismissed:true when KV has the dismissed key set to '1'", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      win_type: "streak", win_title: "Showed up 5 days", win_narrative: "...", week_start: "2026-06-02",
    });
    env.KV_CACHE.get.mockResolvedValue("1");

    const res = await GET();
    const body = await res.json() as { dismissed: boolean };
    expect(body.dismissed).toBe(true);
  });
});

describe("DELETE /api/wins/latest", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await DELETE();
    expect(res.status).toBe(401);
  });

  it("200 and stores dismissed:true in KV", async () => {
    const res = await DELETE();
    expect(res.status).toBe(200);
    const body = await res.json() as { dismissed: boolean };
    expect(body.dismissed).toBe(true);
    // KV.put should have been called with "1" to mark as dismissed
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      expect.stringMatching(/^win_dismissed:/),
      "1",
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });
});
