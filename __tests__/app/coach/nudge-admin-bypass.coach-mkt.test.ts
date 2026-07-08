/**
 * Regression (coach-mkt #32): nudgeClient must REFUSE the platform-admin
 * bypass. Admin bypass is read-only, so an admin must not be able to emit a
 * coach-relationship "you've been away" nudge email to an arbitrary user.
 * Mirrors the REST twin POST /api/coach/clients/[clientId]/nudge, which does
 * `if (!access.ok || access.isAdminBypass) return notFound()`.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockGetUser = jest.fn();
const mockAssert = jest.fn();
const mockSendNudge = jest.fn();
const mockAudit = jest.fn();
const mockGetUserById = jest.fn();

jest.mock("@/lib/cf-context", () => ({
  getEnv: () => env,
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

let profileCounter = 0;

beforeEach(() => {
  jest.clearAllMocks();
  profileCounter = 0;

  mockGetUser.mockResolvedValue({ data: { user: { id: "admin-1" } } });
  mockSendNudge.mockResolvedValue(undefined);
  mockGetUserById.mockResolvedValue({ data: { user: { email: "sam@example.com" } } });

  // No cooldown row; two profile lookups (coach then client) in Promise.all.
  env.DB_AUDIT._stmt.first.mockResolvedValue(null);
  env.DB_CORE._stmt.first.mockImplementation(async () =>
    profileCounter++ === 0
      ? { full_name: "Admin" }
      : { full_name: "Sam Client", last_active_at: null },
  );
});

import { nudgeClient } from "@/app/(coach)/coach/actions";

describe("nudgeClient — admin-bypass boundary", () => {
  it("refuses the platform-admin bypass and sends no email / writes no audit", async () => {
    mockAssert.mockResolvedValue({ ok: true, isAdminBypass: true, connectionId: null });
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: false, error: "Client not connected" });
    expect(mockSendNudge).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("still allows a coach with a real active connection", async () => {
    mockAssert.mockResolvedValue({ ok: true, isAdminBypass: false, connectionId: "c1" });
    const res = await nudgeClient("client-1");
    expect(res).toEqual({ ok: true });
    expect(mockSendNudge).toHaveBeenCalledTimes(1);
  });
});
