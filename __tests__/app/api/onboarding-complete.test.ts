/**
 * POST /api/onboarding/complete
 *
 *   1. 401 unauthenticated
 *   2. Returns existing timestamp when already complete (idempotent)
 *   3. Writes onboarding_completed_at + onboarding_step on first call
 *   4. Audit-logged + fire-and-forget welcome email + notify (mocked
 *      so we just verify they're invoked, not the email body)
 */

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

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...args: unknown[]) => auditMock(...args) }));

const sendWelcomeMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({ sendWelcomeEmail: (...args: unknown[]) => sendWelcomeMock(...args) }));

const notifyMock = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...args: unknown[]) => notifyMock(...args) }));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

/** Minimal Request stand-in: only json() + headers.get are used by the route. */
function makeReq(body?: unknown): Request {
  return {
    json: async () => {
      if (body === undefined) throw new Error("no body");
      return body;
    },
    headers: { get: () => null },
  } as unknown as Request;
}

describe("POST /api/onboarding/complete", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/onboarding/complete/route");
    expect((await POST(makeReq())).status).toBe(401);
  });

  it("returns existing timestamp when already complete (idempotent)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      onboarding_completed_at: "2026-05-01T00:00:00Z",
    });
    const { POST } = await import("@/app/api/onboarding/complete/route");
    const res = await POST(makeReq({}));
    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, unknown>).completedAt).toBe("2026-05-01T00:00:00Z");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("rejects with 400 when acceptance was never recorded and not sent", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      onboarding_completed_at: null,
      terms_accepted_at: null,
    });
    const { POST } = await import("@/app/api/onboarding/complete/route");
    const res = await POST(makeReq({}));
    expect(res.status).toBe(400);
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("writes the timestamp + audits + side-effects on first complete", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)                              // pre-check: not complete
      .mockResolvedValue({ full_name: "Alex" });                 // welcome email lookup
    const { POST } = await import("@/app/api/onboarding/complete/route");
    const res = await POST(makeReq({ acceptedTerms: true }));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(typeof json.completedAt).toBe("string");
    expect(env.DB_CORE._stmt.run).toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "onboarding.completed",
      userId: USER_A,
      success: true,
      metadata: expect.objectContaining({ source: "mobile" }),
    }));
    await flush();
    expect(notifyMock).toHaveBeenCalled();
  });
});
