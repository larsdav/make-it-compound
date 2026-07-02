/**
 * POST /api/coach/invites/[invitationId]/resend — cross-tenant authorization.
 *
 * Production-readiness audit 2026-07-01, finding API-1 (IDOR): the route's
 * second SELECT (the invited_email re-read that feeds the invitation email)
 * used to be scoped by id ALONE, so a coach could resend — and receive the
 * client email address of — another coach's invitation. These tests pin:
 *
 *   1. Coach B cannot resend coach A's invitation (404, no email, no token
 *      rotation) — the black-box IDOR test the audit called out.
 *   2. Defense-in-depth: even if the ownership pre-check inside
 *      resendInvitation() were bypassed, the route's own invited_email
 *      re-read is coach_id-scoped and returns 404 rather than emailing
 *      another coach's client. This is the test that fails on the
 *      unscoped-SELECT bug.
 *   3. Happy path: the owning coach can still resend (200, email sent).
 *
 * The D1 mock emulates real WHERE semantics: an id-only lookup WOULD return
 * another coach's row (like production D1), so an unscoped query can't pass.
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

const mockSendClientInvitationEmail = jest.fn();
jest.mock("@/lib/email", () => ({
  sendClientInvitationEmail: (...args: unknown[]) => mockSendClientInvitationEmail(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

// lib/coach/invitations imports these at module level; mock the same way the
// invitations lib test does so requireActual can load the real module.
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { getUserById: jest.fn() } } }),
}));
jest.mock("@/lib/coach/limits", () => ({
  enforceClientLimit: jest.fn(async () => ({ ok: true, limit: 30, active: 3, plan: "growth" })),
}));

// Partial mock: default delegates to the REAL resendInvitation (so test 1 is a
// true black-box cross-tenant test); the defense-in-depth test overrides it to
// simulate the ownership pre-check being bypassed.
const mockResendInvitation = jest.fn();
jest.mock("@/lib/coach/invitations", () => {
  const actual = jest.requireActual<typeof import("@/lib/coach/invitations")>("@/lib/coach/invitations");
  return { ...actual, resendInvitation: (...args: unknown[]) => mockResendInvitation(...args) };
});

import { POST } from "@/app/api/coach/invites/[invitationId]/resend/route";

const COACH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COACH_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INV_ID  = "11111111-1111-4111-8111-111111111111";

type InvitationRow = {
  id: string;
  coach_id: string;
  invited_email: string;
  personal_message: string | null;
  status: string;
};

// Coach A's invitation — the row coach B must never be able to touch.
let invitationRow: InvitationRow | null = null;

// Both coaches are legitimate approved coaches (cross-TENANT, not privilege
// escalation) — keyed by the caller's bound id like the real table.
let coachProfiles: Record<string, { display_name: string; application_status: string }> = {};

type Call = { sql: string; bindings: unknown[] };
let sessionCalls: Call[] = [];
let coreCalls: Call[] = [];

function wire(db: typeof env.DB_CORE, calls: Call[], firstHandler: (sql: string, bindings: unknown[]) => unknown) {
  const stmt = db._stmt;
  stmt.first.mockReset();
  let lastCall: Call = { sql: "", bindings: [] };
  db.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockImplementation(async () => firstHandler(lastCall.sql, lastCall.bindings));
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
}

beforeEach(() => {
  jest.clearAllMocks();
  sessionCalls = [];
  coreCalls = [];

  invitationRow = {
    id:               INV_ID,
    coach_id:         COACH_A,
    invited_email:    "coach-a-client@example.com",
    personal_message: "Welcome aboard",
    status:           "pending",
  };
  coachProfiles = {
    [COACH_A]: { display_name: "Coach A", application_status: "approved" },
    [COACH_B]: { display_name: "Coach B", application_status: "approved" },
  };

  // Default: the real implementation (ownership check included).
  const actual = jest.requireActual<typeof import("@/lib/coach/invitations")>("@/lib/coach/invitations");
  mockResendInvitation.mockImplementation(actual.resendInvitation);

  // client_invitations with REAL WHERE semantics: a query scoped by both id
  // and coach_id only matches the owner; an id-only query returns the row for
  // ANY caller — exactly what production D1 would do for an unscoped SELECT.
  wire(env.DB_SESSIONS, sessionCalls, (sql, bindings) => {
    if (!invitationRow || !sql.includes("FROM client_invitations")) return null;
    if (sql.includes("id = ?") && sql.includes("coach_id = ?")) {
      return bindings[0] === invitationRow.id && bindings[1] === invitationRow.coach_id
        ? { ...invitationRow }
        : null;
    }
    if (sql.includes("id = ?")) {
      return bindings[0] === invitationRow.id ? { ...invitationRow } : null;
    }
    return null;
  });

  wire(env.DB_CORE, coreCalls, (sql, bindings) => {
    if (sql.includes("FROM coach_profiles")) {
      return coachProfiles[bindings[0] as string] ?? null;
    }
    return null;
  });
});

function makeReq(): NextRequest {
  return new NextRequest(`http://localhost/api/coach/invites/${INV_ID}/resend`, { method: "POST" });
}

function makeCtx(invitationId = INV_ID) {
  return { params: Promise.resolve({ invitationId }) };
}

describe("POST /api/coach/invites/[invitationId]/resend", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(makeReq(), makeCtx());
    expect(res.status).toBe(401);
    expect(mockSendClientInvitationEmail).not.toHaveBeenCalled();
  });

  it("403 when the caller is not an approved coach", async () => {
    mockGetApiUser.mockResolvedValue({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "x@test.com" });
    const res = await POST(makeReq(), makeCtx());
    expect(res.status).toBe(403);
    expect(mockSendClientInvitationEmail).not.toHaveBeenCalled();
  });

  it("cross-tenant: coach B cannot resend coach A's invitation (404, no email, no token rotation)", async () => {
    mockGetApiUser.mockResolvedValue({ id: COACH_B, email: "coach-b@test.com" });

    const res = await POST(makeReq(), makeCtx());

    expect(res.status).toBe(404);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("not_found");
    // Coach A's client email must never leave the server for coach B.
    expect(mockSendClientInvitationEmail).not.toHaveBeenCalled();
    // The invite token must not have been rotated by a non-owner.
    expect(sessionCalls.find((c) => c.sql.includes("UPDATE client_invitations"))).toBeUndefined();
  });

  it("defense-in-depth: the invited_email re-read is coach-scoped even if the ownership pre-check passes", async () => {
    // Simulate resendInvitation's ownership check being bypassed (refactor,
    // race, future bug) — the route's OWN re-read must still refuse to load
    // another coach's row. On the pre-fix code (SELECT ... WHERE id = ? only)
    // this test fails: the row loads and coach A's client gets emailed.
    mockResendInvitation.mockResolvedValue({ ok: true, token: "f".repeat(64) });
    mockGetApiUser.mockResolvedValue({ id: COACH_B, email: "coach-b@test.com" });

    const res = await POST(makeReq(), makeCtx());

    expect(res.status).toBe(404);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("not_found");
    expect(mockSendClientInvitationEmail).not.toHaveBeenCalled();

    // Structural pin: the re-read itself binds the CALLER as coach_id.
    const reRead = sessionCalls.find((c) => c.sql.includes("invited_email, personal_message"));
    expect(reRead).toBeDefined();
    expect(reRead!.sql).toContain("coach_id = ?");
    expect(reRead!.bindings).toEqual([INV_ID, COACH_B]);
  });

  it("200 happy path: the owning coach resends and the client is emailed", async () => {
    mockGetApiUser.mockResolvedValue({ id: COACH_A, email: "coach-a@test.com" });

    const res = await POST(makeReq(), makeCtx());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    // Token rotated by the real resendInvitation…
    expect(sessionCalls.find((c) => c.sql.includes("UPDATE client_invitations"))).toBeDefined();
    // …and the email went to coach A's own client with a fresh token link.
    expect(mockSendClientInvitationEmail).toHaveBeenCalledTimes(1);
    const args = mockSendClientInvitationEmail.mock.calls[0][0] as {
      toEmail: string; coachName: string; inviteUrl: string; personalMessage: string | null;
    };
    expect(args.toEmail).toBe("coach-a-client@example.com");
    expect(args.coachName).toBe("Coach A");
    expect(args.inviteUrl).toMatch(/\/signup\?invite=[0-9a-f]{64}$/);
    expect(args.personalMessage).toBe("Welcome aboard");
  });
});
