/**
 * Tests for POST /api/admin/invite — auth + role gate + invite creation.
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

jest.mock("@/lib/constants", () => ({
  SITE_URL: "https://makeitcompound.com",
  INVITE_TTL_DAYS: 14,
  AUTH_RATE_LIMIT_WINDOW_MS: 900000,
}));

jest.mock("@/lib/email", () => ({
  sendInviteEmail: jest.fn().mockResolvedValue(undefined),
}));

// Drive role lookup via D1 mock by SQL inspection.
let profileRow: { role: string } | null = { role: "admin" };
let insertShouldFail = false;

const ORIGINAL_ADMIN_EMAIL = process.env.ADMIN_EMAIL;

beforeEach(() => {
  jest.clearAllMocks();
  profileRow = { role: "admin" };
  insertShouldFail = false;
  process.env.ADMIN_EMAIL = "admin@test.com";
  mockGetUser.mockResolvedValue({ data: { user: { id: "admin-uuid", email: "admin@test.com" } } });

  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastSql = sql;
    return stmt;
  });
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM profiles")) return profileRow;
    return null;
  });
  stmt.run.mockImplementation(async () => {
    if (insertShouldFail) throw new Error("duplicate key");
    return { success: true, meta: { changes: 1 } };
  });

  const auditStmt = env.DB_AUDIT._stmt;
  env.DB_AUDIT.prepare.mockReturnValue(auditStmt);
  auditStmt.bind.mockReturnValue(auditStmt);
  auditStmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

afterEach(() => {
  if (ORIGINAL_ADMIN_EMAIL === undefined) delete process.env.ADMIN_EMAIL;
  else process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
});

function buildRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/invite", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("POST /api/admin/invite", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({ email: "client@example.com" }));
    expect(res.status).toBe(401);
  });

  it("returns 403 when user is not admin", async () => {
    profileRow = { role: "customer" };
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({ email: "client@example.com" }));
    expect(res.status).toBe(403);
  });

  it("returns 400 for invalid email", async () => {
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({ email: "not-an-email" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for missing email", async () => {
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({}));
    expect(res.status).toBe(400);
  });

  it("returns invite URL on success", async () => {
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({ email: "client@example.com" }));
    expect(res.status).toBe(200);
    const data = await res.json() as { inviteUrl: string; expiresAt: string };
    expect(data.inviteUrl).toContain("/auth/accept-invite/");
    expect(data.expiresAt).toBeDefined();
  });

  it("returns 500 when DB insert fails", async () => {
    insertShouldFail = true;
    const { POST } = await import("@/app/api/admin/invite/route");
    const res = await POST(buildRequest({ email: "client@example.com" }));
    expect(res.status).toBe(500);
  });
});
