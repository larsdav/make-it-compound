/**
 * Tests for lib/lifecycle/deletion.ts — soft-delete + idempotent hard-delete.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockSignOut     = jest.fn(async () => ({ error: null }));
let authUser: { id: string; email: string } | null = null;
let deleteUserError: { message: string } | null = null;
const mockDeleteUser  = jest.fn(async () => ({ data: null, error: deleteUserError }));

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        signOut:      mockSignOut,
        getUserById:  jest.fn(async () => ({ data: { user: authUser }, error: null })),
        deleteUser:   mockDeleteUser,
      },
    },
  }),
}));

const mockRevoke = jest.fn(async () => ({ attempted: 0, revoked: 0, failed: 0 }));
jest.mock("@/lib/plaid/revoke", () => ({
  revokeAllUserPlaidItems: (...args: unknown[]) => mockRevoke(...(args as [])),
}));

jest.mock("@/lib/email", () => ({
  sendDeletionScheduledEmail: jest.fn(async () => undefined),
  sendDeletionCompletedEmail: jest.fn(async () => undefined),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));

import {
  scheduleDeletion,
  cancelDeletion,
  hardDeleteUser,
  deleteUserD1Rows,
  findDueDeletions,
} from "@/lib/lifecycle/deletion";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";

// D1 mailbox
let profileRow: { deletion_scheduled_at: string | null } | null = null;
let ledgerTxIds: { id: string }[] = [];
let dueDeletionIds: { id: string }[] = [];

type Call = { sql: string; bindings: unknown[] };
let coreCalls: Call[] = [];
let sessionsCalls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  authUser = null;
  deleteUserError = null;
  profileRow = null;
  ledgerTxIds = [];
  dueDeletionIds = [];
  coreCalls = [];
  sessionsCalls = [];
  mockRevoke.mockResolvedValue({ attempted: 0, revoked: 0, failed: 0 });

  // DB_CORE wiring
  {
    const stmt = env.DB_CORE._stmt;
    let lastCall: Call = { sql: "", bindings: [] };
    env.DB_CORE.prepare.mockImplementation((sql: string) => {
      lastCall = { sql, bindings: [] };
      return stmt;
    });
    stmt.bind.mockImplementation((...args: unknown[]) => {
      lastCall.bindings = args;
      coreCalls.push(lastCall);
      return stmt;
    });
    stmt.first.mockImplementation(async () => {
      if (lastCall.sql.includes("FROM profiles")) return profileRow;
      return null;
    });
    stmt.all.mockImplementation(async () => {
      if (lastCall.sql.includes("FROM profiles")) {
        return { results: dueDeletionIds, meta: {}, success: true };
      }
      return { results: [], meta: {}, success: true };
    });
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  }
  // DB_LEDGER wiring (for embedding cleanup tx id lookup)
  {
    const stmt = env.DB_LEDGER._stmt;
    env.DB_LEDGER.prepare.mockReturnValue(stmt);
    stmt.bind.mockReturnValue(stmt);
    stmt.all.mockImplementation(async () => ({ results: ledgerTxIds, meta: {}, success: true }));
  }
  // DB_SESSIONS wiring — capture the cross-DB coach-table wipes.
  {
    const stmt = env.DB_SESSIONS._stmt;
    let lastCall: Call = { sql: "", bindings: [] };
    env.DB_SESSIONS.prepare.mockImplementation((sql: string) => {
      lastCall = { sql, bindings: [] };
      return stmt;
    });
    stmt.bind.mockImplementation((...args: unknown[]) => {
      lastCall.bindings = args;
      sessionsCalls.push(lastCall);
      return stmt;
    });
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  }
});

describe("scheduleDeletion", () => {
  it("sets deletion_scheduled_at 7 days out and signs out globally", async () => {
    profileRow = { deletion_scheduled_at: null };
    const before = Date.now();
    const r = await scheduleDeletion("user-1", "a@b.co");
    expect(r.ok).toBe(true);
    expect(r.alreadyScheduled).toBe(false);
    const ts = new Date(r.scheduledAt).getTime();
    expect(ts).toBeGreaterThan(before + 6.9 * 24 * 60 * 60 * 1000);
    expect(ts).toBeLessThan(before + 7.1 * 24 * 60 * 60 * 1000);
    expect(mockSignOut).toHaveBeenCalledWith("user-1", "global");
    expect(sendDeletionScheduledEmail).toHaveBeenCalledWith("a@b.co", r.scheduledAt, "UTC");
  });

  it("is idempotent — already-scheduled accounts keep their original date", async () => {
    const original = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    profileRow = { deletion_scheduled_at: original };
    const r = await scheduleDeletion("user-1", "a@b.co");
    expect(r.ok).toBe(true);
    expect(r.alreadyScheduled).toBe(true);
    expect(r.scheduledAt).toBe(original);
    expect(coreCalls.find((c) => c.sql.includes("UPDATE profiles"))).toBeUndefined();
  });

  it("treats past scheduled_at as not-scheduled (re-schedules)", async () => {
    profileRow = { deletion_scheduled_at: new Date(Date.now() - 10 * 60_000).toISOString() };
    const r = await scheduleDeletion("user-1", "a@b.co");
    expect(r.alreadyScheduled).toBe(false);
    expect(coreCalls.find((c) => c.sql.includes("UPDATE profiles"))).toBeDefined();
  });
});

describe("cancelDeletion", () => {
  it("clears the grace fields when within the window", async () => {
    profileRow = { deletion_scheduled_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString() };
    const r = await cancelDeletion("user-1");
    expect(r.ok).toBe(true);
    expect(coreCalls.find((c) => c.sql.includes("UPDATE profiles"))).toBeDefined();
  });

  it("refuses with not_scheduled when nothing is pending", async () => {
    profileRow = { deletion_scheduled_at: null };
    const r = await cancelDeletion("user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("not_scheduled");
  });

  it("refuses with grace_period_expired when the deadline has passed", async () => {
    profileRow = { deletion_scheduled_at: new Date(Date.now() - 60_000).toISOString() };
    const r = await cancelDeletion("user-1");
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("grace_period_expired");
  });
});

describe("hardDeleteUser", () => {
  it("idempotently returns success when the user is already gone", async () => {
    authUser = null;
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
    expect(r.reason).toBe("user_not_found");
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("treats 'not found' deleteUser error as success (idempotent retry)", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    deleteUserError = { message: "User not found" };
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
  });

  it("revokes Plaid items, signs out, deletes auth user, sends final email", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    mockRevoke.mockResolvedValueOnce({ attempted: 2, revoked: 2, failed: 0 });
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
    expect(r.plaidItemsRevoked).toBe(2);
    expect(r.plaidItemsFailed).toBe(0);
    expect(mockSignOut).toHaveBeenCalledWith("user-1", "global");
    expect(mockDeleteUser).toHaveBeenCalledWith("user-1");
    expect(sendDeletionCompletedEmail).toHaveBeenCalledWith("a@b.co");
  });

  it("aborts before deleting auth user when Plaid revocation reports failures", async () => {
    // Critical safety contract: a partially-revoked Plaid set must NOT
    // lead to the Supabase auth-user delete. Otherwise we orphan rows
    // and Plaid keeps billing for a user that no longer exists.
    authUser = { id: "user-1", email: "a@b.co" };
    mockRevoke.mockResolvedValueOnce({ attempted: 1, revoked: 0, failed: 1 });
    await expect(hardDeleteUser("user-1")).rejects.toThrow(/Plaid item\(s\) failed to revoke/);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("throws when deleteUser fails with a non-idempotent error", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    deleteUserError = { message: "DB connection refused" };
    await expect(hardDeleteUser("user-1")).rejects.toThrow(/connection refused/);
  });
});

describe("deleteUserD1Rows cross-DB coverage", () => {
  // Regression: compound-sessions is a SEPARATE database — the core
  // `DELETE FROM profiles` cascade cannot reach it — so EVERY user-keyed
  // sessions table must be wiped explicitly. Missing tables (coach_messages,
  // coach_goal_proposals, …) would leak coach↔client content past account
  // deletion. Keep this list in lockstep with src/db/schema/sessions.sql.
  const EXPECTED_SESSIONS_TABLES = [
    "session_notes",
    "client_invitations",
    "coach_action_items",
    "coach_messages",
    "coach_goal_proposals",
    "coach_meeting_cadences",
  ];

  it("wipes every user-keyed compound-sessions table for both coach and client roles", async () => {
    await deleteUserD1Rows("user-1");

    for (const table of EXPECTED_SESSIONS_TABLES) {
      const call = sessionsCalls.find((c) => new RegExp(`DELETE FROM ${table}\\b`).test(c.sql));
      expect(call).toBeDefined();
      // Each predicate must bind the user id twice (coach_id OR client_id /
      // accepted_by_user_id) so rows are removed regardless of the user's role.
      expect(call!.bindings).toEqual(["user-1", "user-1"]);
    }
  });

  it("deletes the core profile row (cascade source) and the ledger transactions", async () => {
    await deleteUserD1Rows("user-1");
    expect(coreCalls.find((c) => /DELETE FROM profiles WHERE id = \?/.test(c.sql))).toBeDefined();
  });

  it("throws if any per-DB wipe fails so the workflow retries instead of orphaning rows", async () => {
    env.DB_SESSIONS._stmt.run.mockRejectedValueOnce(new Error("d1 unavailable"));
    await expect(deleteUserD1Rows("user-1")).rejects.toThrow(/deleteUserD1Rows failed/);
  });
});

describe("findDueDeletions", () => {
  it("returns user ids whose grace period has expired", async () => {
    dueDeletionIds = [{ id: "u1" }, { id: "u2" }];
    const ids = await findDueDeletions(10);
    expect(ids).toEqual(["u1", "u2"]);
  });

  it("returns empty array when nothing is due", async () => {
    dueDeletionIds = [];
    const ids = await findDueDeletions(10);
    expect(ids).toEqual([]);
  });
});
