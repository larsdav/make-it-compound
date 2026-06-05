/**
 * POST /api/share/create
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

jest.mock("@/lib/analytics/track", () => ({ track: jest.fn() }));

const mockCountActiveLinks = jest.fn();
jest.mock("@/lib/household-share", () => {
  const actual = jest.requireActual<typeof import("@/lib/household-share")>("@/lib/household-share");
  return { ...actual, countActiveLinks: (...args: unknown[]) => mockCountActiveLinks(...args) };
});

// Static import — never call resetModules, it breaks mock wiring
import { POST } from "@/app/api/share/create/route";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/share/create", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  mockCountActiveLinks.mockResolvedValue(0);
});

describe("POST /api/share/create", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(makeReq({}));
    expect(res.status).toBe(401);
  });

  it("409 when user already has 3 active links", async () => {
    mockCountActiveLinks.mockResolvedValue(3);
    const res = await POST(makeReq({}));
    expect(res.status).toBe(409);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("share_limit_reached");
  });

  it("200 returns shareUrl and expiresAt on success", async () => {
    const res = await POST(makeReq({}));
    expect(res.status).toBe(200);
    const body = await res.json() as { shareUrl: string; expiresAt: string };
    expect(body.shareUrl).toMatch(/\/share\//);
    expect(body.expiresAt).toBeTruthy();
    const daysOut = (new Date(body.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(daysOut).toBeGreaterThan(25);
    expect(daysOut).toBeLessThan(35);
  });

  it("stores label from the request body", async () => {
    await POST(makeReq({ label: "For my coach" }));
    const bindCalls = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(bindCalls).toContain("For my coach");
  });

  it("stores null label when label is empty string", async () => {
    await POST(makeReq({ label: "" }));
    const bindCalls = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(bindCalls).toContain(null);
  });

  it("always binds USER_A as user_id (cross-user isolation)", async () => {
    await POST(makeReq({}));
    const bindCalls = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(bindCalls).toContain(USER_A);
  });
});
