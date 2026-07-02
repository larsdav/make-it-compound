/**
 * POST /api/coach/invites — validation-error wire shape.
 *
 * Production-readiness audit 2026-07-01, finding API-1b: this route used
 * `parsed.error.flatten()` for the 400 payload where the repo standard
 * (lib/api/errors.ts contract, sibling billing routes) carries
 * `parsed.error.issues` — a ZodIssue ARRAY, not flatten()'s
 * `{ formErrors, fieldErrors }` object. Pins the standard `apiError()`
 * shape `{ error, code, issues }` with `issues` as that array, plus the
 * auth gates around it.
 */

import { NextRequest } from "next/server";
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

jest.mock("@/lib/rate-limit", () => ({
  rateLimit:   jest.fn(() => ({ allowed: true, resetAt: Date.now() + 60_000 })),
  rateLimitKv: jest.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

const mockCreateCoachInvitation = jest.fn();
jest.mock("@/lib/coach/invitations", () => ({
  createCoachInvitation: (...args: unknown[]) => mockCreateCoachInvitation(...args),
  listCoachInvitations:  jest.fn(async () => []),
}));

const mockSendClientInvitationEmail = jest.fn();
jest.mock("@/lib/email", () => ({
  sendClientInvitationEmail: (...args: unknown[]) => mockSendClientInvitationEmail(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

import { POST } from "@/app/api/coach/invites/route";

const COACH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/coach/invites", {
    method:  "POST",
    body:    JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: COACH, email: "coach@test.com" });
  const stmt = env.DB_CORE._stmt;
  stmt.first.mockReset();
  stmt.first.mockResolvedValue({ display_name: "Coach A", application_status: "approved" });
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  mockCreateCoachInvitation.mockResolvedValue({
    ok:           true,
    token:        "a".repeat(64),
    invitationId: "11111111-1111-4111-8111-111111111111",
  });
  mockSendClientInvitationEmail.mockResolvedValue(undefined);
});

describe("POST /api/coach/invites", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(makeReq({ email: "client@example.com" }));
    expect(res.status).toBe(401);
    expect(mockCreateCoachInvitation).not.toHaveBeenCalled();
  });

  it("403 when the caller is not an approved coach", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const res = await POST(makeReq({ email: "client@example.com" }));
    expect(res.status).toBe(403);
    expect(mockCreateCoachInvitation).not.toHaveBeenCalled();
  });

  it("400 invalid body returns the standard apiError shape with a ZodIssue array (not flatten())", async () => {
    const res = await POST(makeReq({ email: "not-an-email" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string; code?: string; issues?: unknown };
    expect(body.error).toBe("Invalid body");
    expect(body.code).toBe("bad_request");
    // Repo standard: `issues` is the ZodIssue ARRAY (parsed.error.issues).
    // flatten() would produce `{ formErrors, fieldErrors }` — an object.
    expect(Array.isArray(body.issues)).toBe(true);
    const issues = body.issues as Array<{ path?: unknown; message?: unknown }>;
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]).toHaveProperty("path");
    expect(issues[0]).toHaveProperty("message");
    expect(mockCreateCoachInvitation).not.toHaveBeenCalled();
  });

  it("201 happy path creates the invitation and emails the client", async () => {
    const res = await POST(makeReq({ email: "client@example.com", personalMessage: "hi" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockCreateCoachInvitation).toHaveBeenCalledWith(COACH, "client@example.com", "hi");
    expect(mockSendClientInvitationEmail).toHaveBeenCalledTimes(1);
  });
});
