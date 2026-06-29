/**
 * Tests for lib/lifecycle/deletion.ts — soft-delete + idempotent hard-delete.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
const cenv = env as unknown as CompoundEnv;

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

const mockCancelImmediately = jest.fn(async () => undefined);
let billingProviderThrows = false;
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => {
    if (billingProviderThrows) throw new Error("billing not configured");
    return { cancelImmediately: mockCancelImmediately };
  },
}));

import {
  scheduleDeletion,
  cancelDeletion,
  hardDeleteUser,
  cancelBillingForUser,
  deleteUserD1Rows,
  releaseHouseholdPartners,
  findDueDeletions,
} from "@/lib/lifecycle/deletion";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";

// D1 mailbox
let profileRow: { deletion_scheduled_at: string | null } | null = null;
let subscriptionRow: { billing_subscription_ref: string | null } | null = null;
let coachSubscriptionRow: { billing_subscription_ref: string | null } | null = null;
let ledgerTxIds: { id: string }[] = [];
let dueDeletionIds: { id: string }[] = [];

type Call = { sql: string; bindings: unknown[] };
let coreCalls: Call[] = [];
let sessionsCalls: Call[] = [];
let ledgerCalls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  authUser = null;
  deleteUserError = null;
  profileRow = null;
  subscriptionRow = null;
  coachSubscriptionRow = null;
  billingProviderThrows = false;
  ledgerTxIds = [];
  dueDeletionIds = [];
  coreCalls = [];
  sessionsCalls = [];
  ledgerCalls = [];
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
      if (lastCall.sql.includes("FROM coach_subscriptions")) return coachSubscriptionRow;
      if (lastCall.sql.includes("FROM subscriptions")) return subscriptionRow;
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
  // DB_LEDGER wiring — capture the cross-DB ledger wipes (and the legacy
  // embedding cleanup tx id lookup).
  {
    const stmt = env.DB_LEDGER._stmt;
    let lastCall: Call = { sql: "", bindings: [] };
    env.DB_LEDGER.prepare.mockImplementation((sql: string) => {
      lastCall = { sql, bindings: [] };
      return stmt;
    });
    stmt.bind.mockImplementation((...args: unknown[]) => {
      lastCall.bindings = args;
      ledgerCalls.push(lastCall);
      return stmt;
    });
    stmt.all.mockImplementation(async () => ({ results: ledgerTxIds, meta: {}, success: true }));
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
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

describe("cancelBillingForUser", () => {
  it("does nothing when the user has no active subscription", async () => {
    subscriptionRow = null;
    coachSubscriptionRow = null;
    const r = await cancelBillingForUser("user-1");
    expect(r).toEqual({ cancelled: 0, skipped: 0 });
    expect(mockCancelImmediately).not.toHaveBeenCalled();
  });

  it("cancels both a consumer AND a coach subscription immediately", async () => {
    subscriptionRow = { billing_subscription_ref: "sub_consumer" };
    coachSubscriptionRow = { billing_subscription_ref: "sub_coach" };
    const r = await cancelBillingForUser("user-1");
    expect(r).toEqual({ cancelled: 2, skipped: 0 });
    expect(mockCancelImmediately).toHaveBeenCalledWith("sub_consumer");
    expect(mockCancelImmediately).toHaveBeenCalledWith("sub_coach");
  });

  it("propagates a real provider cancel failure so the workflow step retries", async () => {
    subscriptionRow = { billing_subscription_ref: "sub_consumer" };
    mockCancelImmediately.mockRejectedValueOnce(new Error("paddle 500"));
    await expect(cancelBillingForUser("user-1")).rejects.toThrow(/paddle 500/);
  });

  it("skips (does not throw) when billing is unconfigured but a ref exists", async () => {
    subscriptionRow = { billing_subscription_ref: "sub_consumer" };
    billingProviderThrows = true;
    const r = await cancelBillingForUser("user-1");
    expect(r).toEqual({ cancelled: 0, skipped: 1 });
    expect(mockCancelImmediately).not.toHaveBeenCalled();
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

  // Regression: compound-ledger is a SEPARATE database with NO cross-DB
  // cascade — so EVERY user-keyed ledger table must be wiped explicitly or its
  // rows (financial aggregates, transfer linkage, investment holdings) leak
  // past account deletion. Keep this list in lockstep with the user_id-keyed
  // tables in src/db/schema/ledger.sql (transactions_fts self-cleans via the
  // transactions AFTER DELETE trigger).
  const EXPECTED_LEDGER_TABLES = [
    "transactions",
    "transaction_monthly_summary",
    "transfer_pairs",
    "account_holdings",
  ];

  it("wipes every user-keyed compound-ledger table", async () => {
    await deleteUserD1Rows("user-1");

    for (const table of EXPECTED_LEDGER_TABLES) {
      const call = ledgerCalls.find((c) => new RegExp(`DELETE FROM ${table} WHERE user_id = \\?`).test(c.sql));
      expect(call).toBeDefined();
      expect(call!.bindings).toEqual(["user-1"]);
    }
  });

  it("throws if any per-DB wipe fails so the workflow retries instead of orphaning rows", async () => {
    env.DB_SESSIONS._stmt.run.mockRejectedValueOnce(new Error("d1 unavailable"));
    await expect(deleteUserD1Rows("user-1")).rejects.toThrow(/deleteUserD1Rows failed/);
  });
});

describe("releaseHouseholdPartners (COMP-2)", () => {
  // Regression: households.owner_id is FK ON DELETE CASCADE on profiles(id), so
  // deleting an OWNER's profile deletes the households row. profiles.household_id
  // has NO FK (app-enforced), so a partner would be left pointing at a deleted
  // household → silently degraded to solo scope. The owner deletion MUST null
  // out partners FIRST, while the households row still exists.

  it("nulls household_id + role for partners of a household the user OWNS", async () => {
    // The partner SELECT (FROM profiles) returns one partner via dueDeletionIds.
    dueDeletionIds = [{ id: "partner-1" }];
    const freed = await releaseHouseholdPartners("owner-1", cenv);
    expect(freed).toEqual(["partner-1"]);

    const update = coreCalls.find((c) => /UPDATE profiles SET household_id = NULL/.test(c.sql));
    expect(update).toBeDefined();
    expect(update!.sql).toMatch(/household_role = 'member'/);
    // Scoped to OTHER members of a household this user owns, never the user.
    expect(update!.sql).toMatch(/WHERE owner_id = \?/);
    expect(update!.bindings).toEqual(["owner-1", "owner-1"]);

    // The freed partner's cached scope/profile/gate are busted immediately.
    const deletedKeys = env.KV_CACHE.delete.mock.calls.flat();
    expect(deletedKeys.some((k) => String(k).includes("partner-1"))).toBe(true);
  });

  it("no-ops when the user owns no household (a plain member's deletion)", async () => {
    dueDeletionIds = [];
    const freed = await releaseHouseholdPartners("member-1", cenv);
    expect(freed).toEqual([]);
    expect(coreCalls.find((c) => /UPDATE profiles SET household_id = NULL/.test(c.sql))).toBeUndefined();
    expect(env.KV_CACHE.delete).not.toHaveBeenCalled();
  });

  it("frees partners BEFORE deleting the owner's profile (ordering)", async () => {
    dueDeletionIds = [{ id: "partner-1" }];
    await deleteUserD1Rows("owner-1");
    const updateIdx = coreCalls.findIndex((c) => /UPDATE profiles SET household_id = NULL/.test(c.sql));
    const deleteIdx = coreCalls.findIndex((c) => /DELETE FROM profiles WHERE id = \?/.test(c.sql));
    expect(updateIdx).toBeGreaterThanOrEqual(0);
    expect(deleteIdx).toBeGreaterThanOrEqual(0);
    // The null-out must precede the cascade-triggering profile delete.
    expect(updateIdx).toBeLessThan(deleteIdx);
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
