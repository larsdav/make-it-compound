/**
 * Tests for lib/coach/invitations.ts.redeemInvitation — critical path.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Auth admin client — only auth.admin.getUserById is exercised here.
let authUserEmail = "client@example.com";
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: jest.fn(async () => ({
          data: { user: { id: "user-1", email: authUserEmail } },
          error: null,
        })),
      },
    },
  }),
}));

let limitOk = true;
jest.mock("@/lib/coach/limits", () => ({
  enforceClientLimit: jest.fn(async () => ({
    ok: limitOk,
    limit: 30,
    active: limitOk ? 5 : 30,
    plan: "growth",
    reason: limitOk ? undefined : "client_limit_reached",
  })),
}));

import { redeemInvitation } from "@/lib/coach/invitations";

// Drive .first() per-DB and per-SQL.
type InvitationRow = {
  id: string;
  coach_id: string;
  invited_email: string;
  status: "pending" | "accepted" | "expired" | "revoked";
  expires_at: string;
};

let invitationRow: InvitationRow | null = null;
let coreExistingConn: { id: string } | null = null;

type Call = { sql: string; bindings: unknown[] };
let coreCalls: Call[] = [];
let sessionCalls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  invitationRow = null;
  authUserEmail = "client@example.com";
  limitOk = true;
  coreExistingConn = null;
  coreCalls = [];
  sessionCalls = [];

  function wire(db: typeof env.DB_CORE, calls: Call[], firstHandler: (sql: string) => unknown) {
    const stmt = db._stmt;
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
    stmt.first.mockImplementation(async () => firstHandler(lastCall.sql));
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  }

  wire(env.DB_SESSIONS, sessionCalls, (sql) => {
    if (sql.includes("FROM client_invitations")) return invitationRow;
    return null;
  });
  wire(env.DB_CORE, coreCalls, (sql) => {
    if (sql.includes("FROM coach_connections")) return coreExistingConn;
    return null;
  });
});

function pendingInvitation(overrides: Partial<InvitationRow> = {}): InvitationRow {
  return {
    id: "inv-1",
    coach_id: "coach-1",
    invited_email: "client@example.com",
    status: "pending",
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

describe("redeemInvitation", () => {
  it("rejects an unknown token", async () => {
    invitationRow = null;
    const r = await redeemInvitation("nonexistent", "user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("invalid_token");
  });

  it("rejects an already-accepted invitation", async () => {
    invitationRow = pendingInvitation({ status: "accepted" });
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("accepted");
  });

  it("flips an expired invitation to status='expired'", async () => {
    invitationRow = pendingInvitation({ expires_at: new Date(Date.now() - 60_000).toISOString() });
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("expired");
    expect(sessionCalls.find((c) => c.sql.includes("status = 'expired'"))).toBeDefined();
  });

  it("blocks redemption when the auth user's email != invited_email", async () => {
    invitationRow = pendingInvitation({ invited_email: "alice@example.com" });
    authUserEmail = "mallory@example.com";
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("email_mismatch");
    expect(coreCalls.find((c) => c.sql.includes("INSERT INTO coach_connections"))).toBeUndefined();
  });

  it("expires the invitation if the coach has since hit their limit", async () => {
    invitationRow = pendingInvitation();
    limitOk = false;
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("coach_at_limit");
    expect(sessionCalls.find((c) => c.sql.includes("status = 'expired'"))).toBeDefined();
  });

  it("creates the connection and marks accepted on the happy path", async () => {
    invitationRow = pendingInvitation();
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(true);
    expect(r.coachId).toBe("coach-1");
    expect(coreCalls.find((c) => c.sql.includes("INSERT INTO coach_connections"))).toBeDefined();
    expect(sessionCalls.find((c) => c.sql.includes("status = 'accepted'"))).toBeDefined();
  });

  it("updates the existing connection rather than inserting when one is active", async () => {
    invitationRow = pendingInvitation();
    coreExistingConn = { id: "conn-1" };
    const r = await redeemInvitation("token", "user-1");
    expect(r.ok).toBe(true);
    expect(coreCalls.find((c) => c.sql.includes("UPDATE coach_connections"))).toBeDefined();
    expect(coreCalls.find((c) => c.sql.includes("INSERT INTO coach_connections"))).toBeUndefined();
  });
});
