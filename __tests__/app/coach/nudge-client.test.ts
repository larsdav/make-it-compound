/**
 * Tests for app/(coach)/coach/actions.ts → nudgeClient.
 *
 * Coverage:
 *   • unauthorized → soft error
 *   • coach without active connection → soft error
 *   • within 7-day cooldown → blocked with day-count error
 *   • client email missing → email-unavailable error
 *   • email send throws → graceful error
 *   • happy path → audit + revalidate + ok
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

// Server-action helpers — getUser drives auth, assertCoachAccess drives gate.
const mockGetUser  = jest.fn();
const mockAssert   = jest.fn();
const mockSendNudge = jest.fn();
const mockAudit    = jest.fn();
const mockGetUserById = jest.fn();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: () => mockGetUser() },
  }),
}));

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: (id: string) => mockGetUserById(id) } },
  }),
}));

jest.mock("@/lib/coach/access", () => ({
  assertCoachAccess: (...args: unknown[]) => mockAssert(...args),
}));

jest.mock("@/lib/email", () => ({
  sendCoachNudgeEmail: (...args: unknown[]) => mockSendNudge(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => mockAudit(...args),
}));

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

// SQL routing: DB_AUDIT for cooldown SELECT, DB_CORE for profile lookups.
let coolDownRow: { created_at: string } | null = null;
let coachRow:    { full_name: string | null } | null = null;
let clientRow:   { full_name: string | null; last_active_at: string | null } | null = null;

beforeEach(() => {
  jest.clearAllMocks();
  coolDownRow = null;
  coachRow    = { full_name: "Pat Coach" };
  clientRow   = { full_name: "Sam Client", last_active_at: null };

  mockGetUser.mockResolvedValue({ data: { user: { id: "coach-1" } } });
  mockAssert.mockResolvedValue({ ok: true, isAdminBypass: false, connectionId: "c1" });
  mockSendNudge.mockResolvedValue(undefined);
  mockGetUserById.mockResolvedValue({ data: { user: { email: "sam@example.com" } } });

  const audit = env.DB_AUDIT._stmt;
  const core  = env.DB_CORE._stmt;
  let lastSqlAudit = "";
  let lastSqlCore  = "";

  env.DB_AUDIT.prepare.mockImplementation((sql: string) => { lastSqlAudit = sql; return audit; });
  env.DB_CORE.prepare .mockImplementation((sql: string) => { lastSqlCore  = sql; return core;  });

  audit.first.mockImplementation(async () => coolDownRow);
  core.first.mockImplementation(async () => {
    if (lastSqlCore.includes("WHERE id = ?")) {
      // Two profile lookups happen in Promise.all — disambiguate by binding.
      // Order in the action: coach, then client. The mock returns coachRow
      // first, then clientRow, by counter.
      return profileCounter++ === 0 ? coachRow : clientRow;
    }
    return null;
  });
  // Also touch unused var so eslint stays happy
  void lastSqlAudit;
});

let profileCounter = 0;
beforeEach(() => { profileCounter = 0; });

import { nudgeClient } from "@/app/(coach)/coach/actions";

describe("nudgeClient", () => {
  it("returns error when not signed in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: false, error: "Not signed in" });
    expect(mockSendNudge).not.toHaveBeenCalled();
  });

  it("returns error when coach has no connection to the client", async () => {
    mockAssert.mockResolvedValue({ ok: false });
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: false, error: "Client not connected" });
    expect(mockSendNudge).not.toHaveBeenCalled();
  });

  it("blocks a second nudge inside the 7-day cooldown", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    coolDownRow = { created_at: twoDaysAgo };
    const res = await nudgeClient("client-1");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Already nudged.*5 days?/);
    expect(mockSendNudge).not.toHaveBeenCalled();
  });

  it("allows after the cooldown elapses", async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
    coolDownRow = { created_at: eightDaysAgo };
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: true });
    expect(mockSendNudge).toHaveBeenCalledTimes(1);
  });

  it("returns error when client email cannot be resolved", async () => {
    mockGetUserById.mockResolvedValue({ data: { user: null } });
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: false, error: "Client email unavailable" });
    expect(mockSendNudge).not.toHaveBeenCalled();
  });

  it("returns error when email send throws", async () => {
    mockSendNudge.mockRejectedValue(new Error("resend down"));
    const res = await nudgeClient("client-1");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/try again/i);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("happy path: sends email, writes audit, returns ok", async () => {
    clientRow = { full_name: "Sam Client", last_active_at: new Date(Date.now() - 30 * 86_400_000).toISOString() };
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: true });
    expect(mockSendNudge).toHaveBeenCalledWith(expect.objectContaining({
      clientEmail: "sam@example.com",
      clientName:  "Sam Client",
      coachName:   "Pat Coach",
      daysInactive: expect.any(Number),
    }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId:     "coach-1",
      action:     "coach.nudge_sent",
      resourceId: "client-1",
      success:    true,
    }));
  });
});
