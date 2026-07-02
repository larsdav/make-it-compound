/**
 * Tests for lib/coach/access.ts — assertCoachAccess.
 *
 * AUTH-1 contract: the admin bypass grants only for the verified PLATFORM
 * admin — BOTH profiles.role='admin' AND the request's verified identity
 * (getApiUser: bearer token or session cookie, never a spoofable header)
 * matching requesterId with an email equal to ADMIN_EMAIL (fail CLOSED when
 * unset). Bare role='admin' must never be sufficient. Connection-based coach
 * access is independent of the bypass and never touches the admin machinery.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const mockEnv = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => Promise.resolve(mockEnv),
  getEnv:      () => mockEnv,
  waitUntil:   (p: Promise<unknown>) => { void p.catch(() => undefined); },
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...args: unknown[]) => mockGetApiUser(...args),
}));

import { assertCoachAccess } from "@/lib/coach/access";

const COACH_ID    = "coach-1";
const ADMIN_ID    = "admin-1";
const CLIENT_ID   = "client-1";
const ADMIN_EMAIL = "admin@test.com";

let connectionRow: { id: string } | null = null;
let roleRow:       { role: string } | null = null;
let lastSql = "";

const ORIGINAL_ADMIN_EMAIL = process.env.ADMIN_EMAIL;

beforeEach(() => {
  jest.clearAllMocks();
  connectionRow = null;
  roleRow       = null;
  lastSql       = "";
  process.env.ADMIN_EMAIL = ADMIN_EMAIL;
  // Route D1 reads by the last-prepared SQL: the connection check, the role
  // short-circuit inside assertCoachAccess, and isPlatformAdmin's own role
  // read all flow through the same statement mock.
  mockEnv.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastSql = sql;
    return mockEnv.DB_CORE._stmt;
  });
  mockEnv.DB_CORE._stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM coach_connections")) return connectionRow;
    if (lastSql.includes("FROM profiles")) return roleRow;
    return null;
  });
  mockGetApiUser.mockResolvedValue(null);
});

afterAll(() => {
  if (ORIGINAL_ADMIN_EMAIL === undefined) delete process.env.ADMIN_EMAIL;
  else process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
});

describe("assertCoachAccess — connection path", () => {
  it("grants on an active coach_connections row and never consults the admin machinery", async () => {
    connectionRow = { id: "conn-1" };
    const result = await assertCoachAccess(COACH_ID, CLIENT_ID);
    expect(result).toEqual({ ok: true, connectionId: "conn-1" });
    expect(mockGetApiUser).not.toHaveBeenCalled();
  });

  it("denies empty ids and self-access", async () => {
    expect((await assertCoachAccess("", CLIENT_ID)).ok).toBe(false);
    expect((await assertCoachAccess(COACH_ID, "")).ok).toBe(false);
    expect((await assertCoachAccess(COACH_ID, COACH_ID)).ok).toBe(false);
  });

  it("denies a non-admin requester without a connection (no identity lookup)", async () => {
    roleRow = { role: "customer" };
    const result = await assertCoachAccess(COACH_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
    expect(mockGetApiUser).not.toHaveBeenCalled();
  });
});

describe("assertCoachAccess — admin bypass (AUTH-1)", () => {
  beforeEach(() => {
    roleRow = { role: "admin" };
  });

  it("grants the bypass for the verified platform admin (role + ADMIN_EMAIL match)", async () => {
    mockGetApiUser.mockResolvedValue({ id: ADMIN_ID, email: ADMIN_EMAIL });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result).toEqual({ ok: true, isAdminBypass: true, connectionId: null });
  });

  it("matches ADMIN_EMAIL case-insensitively", async () => {
    mockGetApiUser.mockResolvedValue({ id: ADMIN_ID, email: "ADMIN@TEST.COM" });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(true);
    expect(result.isAdminBypass).toBe(true);
  });

  it("DENIES bare role='admin' when the verified email does not match ADMIN_EMAIL", async () => {
    mockGetApiUser.mockResolvedValue({ id: ADMIN_ID, email: "someone@else.com" });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });

  it("fails CLOSED when ADMIN_EMAIL is unset", async () => {
    delete process.env.ADMIN_EMAIL;
    mockGetApiUser.mockResolvedValue({ id: ADMIN_ID, email: ADMIN_EMAIL });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });

  it("denies when the verified request identity is a DIFFERENT user than requesterId", async () => {
    mockGetApiUser.mockResolvedValue({ id: "other-user", email: ADMIN_EMAIL });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });

  it("denies when the request identity cannot be resolved (null)", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });

  it("fails closed when identity resolution throws", async () => {
    mockGetApiUser.mockRejectedValue(new Error("outside request scope"));
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });

  it("denies when D1 says the requester's role is no longer admin (either read)", async () => {
    roleRow = { role: "coach" };
    mockGetApiUser.mockResolvedValue({ id: ADMIN_ID, email: ADMIN_EMAIL });
    const result = await assertCoachAccess(ADMIN_ID, CLIENT_ID);
    expect(result.ok).toBe(false);
  });
});
