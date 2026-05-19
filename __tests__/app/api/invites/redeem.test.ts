/**
 * Tests for GET /api/invites/redeem — navigation-style invite acceptance.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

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

let inviteRow: {
  id: string;
  email: string;
  expires_at: string;
  redeemed_at: string | null;
  first_name: string | null;
  last_name: string | null;
  household_size: number | null;
  invited_by: string | null;
} | null = null;

beforeEach(() => {
  jest.clearAllMocks();
  inviteRow = null;
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "client@example.com" } } });

  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockImplementation(async () => inviteRow);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function buildRequest(params: Record<string, string>) {
  const url = new URL("http://localhost/api/invites/redeem");
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  return new NextRequest(url);
}

describe("GET /api/invites/redeem", () => {
  it("redirects to /app when no token provided", async () => {
    const { GET } = await import("@/app/api/invites/redeem/route");
    const res = await GET(buildRequest({}));
    expect(res.headers.get("location")).toContain("/app");
  });

  it("redirects to sign-in when not authenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/invites/redeem/route");
    const res = await GET(buildRequest({ token: "a".repeat(32) }));
    expect(res.headers.get("location")).toContain("/auth/sign-in");
  });

  it("redirects to /app after successfully redeeming a valid invite", async () => {
    inviteRow = {
      id: "invite-uuid",
      email: "client@example.com",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      redeemed_at: null,
      first_name: "Jane",
      last_name: "Smith",
      household_size: 3,
      invited_by: "admin-uuid",
    };
    const { GET } = await import("@/app/api/invites/redeem/route");
    const res = await GET(buildRequest({ token: "a".repeat(32) }));
    expect(res.headers.get("location")).toContain("/app");
  });

  it("redirects to /app even when invite is already redeemed", async () => {
    inviteRow = {
      id: "invite-uuid",
      email: "client@example.com",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      redeemed_at: new Date().toISOString(),
      first_name: null,
      last_name: null,
      household_size: null,
      invited_by: null,
    };
    const { GET } = await import("@/app/api/invites/redeem/route");
    const res = await GET(buildRequest({ token: "a".repeat(32) }));
    expect(res.headers.get("location")).toContain("/app");
  });

  it("redirects to /app when invite is not found", async () => {
    inviteRow = null;
    const { GET } = await import("@/app/api/invites/redeem/route");
    const res = await GET(buildRequest({ token: "a".repeat(32) }));
    expect(res.headers.get("location")).toContain("/app");
  });
});
