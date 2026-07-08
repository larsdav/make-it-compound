/**
 * Regression (coach-mkt #31): resendCoachInvite's post-resend re-read of
 * client_invitations (to fetch invited_email + personal_message for the
 * reminder send) MUST be scoped by coach_id, per the API-1 invariant
 * (specs/coach-platform.md) and matching the REST twin
 * POST /api/coach/invites/[invitationId]/resend.
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockGetUser = jest.fn();
const mockResend = jest.fn();
const mockSendInvite = jest.fn();
const mockAudit = jest.fn();

jest.mock("@/lib/cf-context", () => ({
  getEnv: () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: () => mockGetUser() },
  }),
}));

jest.mock("@/lib/coach/invitations", () => ({
  createCoachInvitation: jest.fn(),
  resendInvitation: (...args: unknown[]) => mockResend(...args),
}));

jest.mock("@/lib/email", () => ({
  sendClientInvitationEmail: (...args: unknown[]) => mockSendInvite(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => mockAudit(...args),
}));

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

let capturedSessionsSql = "";

beforeEach(() => {
  jest.clearAllMocks();
  capturedSessionsSql = "";

  mockGetUser.mockResolvedValue({ data: { user: { id: "coach-1" } } });
  mockResend.mockResolvedValue({ ok: true, token: "fresh-token" });
  mockSendInvite.mockResolvedValue(undefined);

  // assertCoach() reads coach_profiles from DB_CORE.
  env.DB_CORE._stmt.first.mockResolvedValue({
    display_name: "Pat Coach",
    application_status: "approved",
  });

  // The re-read runs on DB_SESSIONS — capture the SQL, return an invitation.
  const sessions = env.DB_SESSIONS._stmt;
  env.DB_SESSIONS.prepare.mockImplementation((sql: string) => {
    capturedSessionsSql = sql;
    return sessions;
  });
  sessions.first.mockResolvedValue({
    invited_email: "invitee@example.com",
    personal_message: null,
  });
});

import { resendCoachInvite } from "@/app/(coach)/coach/invite/actions";

function formData(id: string): FormData {
  const fd = new FormData();
  fd.append("invitationId", id);
  return fd;
}

describe("resendCoachInvite — coach_id-scoped re-read (API-1)", () => {
  it("re-reads client_invitations scoped by coach_id and binds the caller's id", async () => {
    const res = await resendCoachInvite(formData("inv-1"));

    expect(res).toEqual({ ok: true });
    // The re-read SQL must re-scope by coach_id, not trust the prior call.
    expect(capturedSessionsSql).toMatch(/coach_id\s*=\s*\?/i);
    // ...and bind (invitationId, coachUserId) in that order.
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("inv-1", "coach-1");
    expect(mockSendInvite).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: "invitee@example.com" }),
    );
  });

  it("returns 'Invitation not found' when the scoped re-read matches no row", async () => {
    env.DB_SESSIONS._stmt.first.mockResolvedValue(null);
    const res = await resendCoachInvite(formData("inv-2"));
    expect(res).toEqual({ ok: false, error: "Invitation not found" });
    expect(mockSendInvite).not.toHaveBeenCalled();
  });
});
