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

// Vectorize purge seam (AI-1) — deletion.ts collects the ledger ids itself
// and hands them to this helper; records call order via `ops`.
const mockDeleteEmbeddings = jest.fn(async (_ids: string[], _env: unknown) => undefined);
jest.mock("@/lib/ai/embeddings", () => ({
  deleteTransactionEmbeddings: (...args: unknown[]) => {
    ops.push("vectorize-delete");
    return mockDeleteEmbeddings(...(args as [string[], unknown]));
  },
}));

// Categories-cache bust seam (deleted user's own KV entries). The real module
// pulls the wealth-building/household graph in; the deletion tests only need
// to see that the helper is invoked with the right user.
const mockInvalidateCategories = jest.fn(async (_userId: string, _env: unknown) => undefined);
jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: (...args: unknown[]) =>
    mockInvalidateCategories(...(args as [string, unknown])),
}));

import {
  scheduleDeletion,
  cancelDeletion,
  hardDeleteUser,
  cancelBillingForUser,
  deleteUserD1Rows,
  deleteUserVectorizeEmbeddings,
  deleteAuthUserAndAudit,
  lookupAuthUserForDeletion,
  releaseHouseholdPartners,
  findDueDeletions,
  DELETION_TOMBSTONE_PREFIX,
} from "@/lib/lifecycle/deletion";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";

// D1 mailbox
let profileRow: { deletion_scheduled_at: string | null } | null = null;
let subscriptionRow: { billing_subscription_ref: string | null } | null = null;
let coachSubscriptionRow: { billing_subscription_ref: string | null } | null = null;
let ledgerTxIds: { id: string }[] = [];
let dueDeletionIds: { id: string }[] = [];
let seatRows: { id: string; client_user_id: string; started_at: string }[] = [];
// Cross-mock operation-order journal (Vectorize call vs D1 statements).
let ops: string[] = [];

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
  seatRows = [];
  ops = [];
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
      if (/DELETE FROM profiles WHERE id = \?/.test(lastCall.sql)) ops.push("profiles-delete");
      if (/UPDATE sponsored_seats/.test(lastCall.sql)) ops.push("seats-lapse");
      if (/INSERT OR IGNORE INTO sponsored_seats/.test(lastCall.sql)) ops.push("seats-marker");
      return stmt;
    });
    stmt.first.mockImplementation(async () => {
      if (lastCall.sql.includes("FROM profiles")) return profileRow;
      if (lastCall.sql.includes("FROM coach_subscriptions")) return coachSubscriptionRow;
      if (lastCall.sql.includes("FROM subscriptions")) return subscriptionRow;
      return null;
    });
    stmt.all.mockImplementation(async () => {
      if (lastCall.sql.includes("FROM sponsored_seats")) {
        return { results: seatRows, meta: {}, success: true };
      }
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
  // KV wiring — journal tombstone writes into the ops order log, and re-pin
  // the read defaults (jest.clearAllMocks clears calls but NOT per-test
  // mockImplementation overrides, so they'd otherwise leak between tests).
  env.KV_CACHE.put.mockImplementation(async (key: unknown) => {
    if (String(key).startsWith(DELETION_TOMBSTONE_PREFIX)) ops.push("tombstone-put");
  });
  env.KV_CACHE.get.mockImplementation(async () => null);
  env.KV_CACHE.list.mockImplementation(async () => ({ keys: [], list_complete: true, cursor: undefined }));
});

describe("scheduleDeletion", () => {
  it("sets deletion_scheduled_at 7 days out and signs out globally with the caller's JWT", async () => {
    profileRow = { deletion_scheduled_at: null };
    const before = Date.now();
    const r = await scheduleDeletion("user-1", "a@b.co", { callerJwt: "caller-jwt" });
    expect(r.ok).toBe(true);
    expect(r.alreadyScheduled).toBe(false);
    const ts = new Date(r.scheduledAt).getTime();
    expect(ts).toBeGreaterThan(before + 6.9 * 24 * 60 * 60 * 1000);
    expect(ts).toBeLessThan(before + 7.1 * 24 * 60 * 60 * 1000);
    // gotrue's /logout is keyed off a JWT — the access token, never the user
    // id (the pre-2026-07-01 signOut(userId) call 401'd silently).
    expect(mockSignOut).toHaveBeenCalledWith("caller-jwt", "global");
    expect(sendDeletionScheduledEmail).toHaveBeenCalledWith("a@b.co", r.scheduledAt, "UTC");
  });

  it("still schedules without a caller JWT — no bogus signOut attempt", async () => {
    profileRow = { deletion_scheduled_at: null };
    const r = await scheduleDeletion("user-1", "a@b.co");
    expect(r.ok).toBe(true);
    expect(mockSignOut).not.toHaveBeenCalled();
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

  it("revokes Plaid items, deletes auth user, sends final email", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    mockRevoke.mockResolvedValueOnce({ attempted: 2, revoked: 2, failed: 0 });
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
    expect(r.plaidItemsRevoked).toBe(2);
    expect(r.plaidItemsFailed).toBe(0);
    // signOutUserSessions is an honest no-op (no JWT at this point; gotrue
    // can't revoke by user id) — deleteUser is the session revocation.
    expect(mockSignOut).not.toHaveBeenCalled();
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

describe("deleteUserVectorizeEmbeddings (AI-1)", () => {
  it("collects the user's ledger transaction ids and deletes their vectors", async () => {
    ledgerTxIds = [{ id: "txn-a" }, { id: "txn-b" }];
    const r = await deleteUserVectorizeEmbeddings("user-1");
    expect(r).toEqual({ count: 2 });
    expect(mockDeleteEmbeddings).toHaveBeenCalledTimes(1);
    expect(mockDeleteEmbeddings).toHaveBeenCalledWith(["txn-a", "txn-b"], env);
    // Ids come from a ledger SELECT — the only source that exists pre-wipe.
    const select = ledgerCalls.find((c) => /SELECT id FROM transactions WHERE user_id = \?/.test(c.sql));
    expect(select).toBeDefined();
  });

  it("no-ops when the user has no transactions", async () => {
    ledgerTxIds = [];
    const r = await deleteUserVectorizeEmbeddings("user-1");
    expect(r).toEqual({ count: 0 });
    expect(mockDeleteEmbeddings).not.toHaveBeenCalled();
  });

  it("is best-effort: a Vectorize failure resolves (logged) instead of aborting deletion", async () => {
    ledgerTxIds = [{ id: "txn-a" }];
    mockDeleteEmbeddings.mockRejectedValueOnce(new Error("vectorize down"));
    await expect(deleteUserVectorizeEmbeddings("user-1")).resolves.toEqual({ count: 0 });
  });

  it("hardDeleteUser purges vectors with ids collected BEFORE the D1 wipe", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    ledgerTxIds = [{ id: "txn-a" }];
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
    expect(mockDeleteEmbeddings).toHaveBeenCalledWith(["txn-a"], env);
    // Ordering: the Vectorize purge fires before the profiles cascade delete.
    expect(ops.indexOf("vectorize-delete")).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf("profiles-delete")).toBeGreaterThan(ops.indexOf("vectorize-delete"));
  });

  it("hardDeleteUser still completes when the vector purge fails (best-effort)", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    ledgerTxIds = [{ id: "txn-a" }];
    mockDeleteEmbeddings.mockRejectedValueOnce(new Error("vectorize down"));
    const r = await hardDeleteUser("user-1");
    expect(r.ok).toBe(true);
    expect(mockDeleteUser).toHaveBeenCalledWith("user-1");
  });
});

describe("deletion tombstone (LIFE-2)", () => {
  const KEY = "deletion-pending:user-1";

  it("writes the tombstone BEFORE the D1 wipe, with createdAt mirrored into KV metadata", async () => {
    await deleteUserD1Rows("user-1");
    const put = env.KV_CACHE.put.mock.calls.find(([k]) => k === KEY);
    expect(put).toBeDefined();
    const value = JSON.parse(put![1] as string);
    expect(value.userId).toBe("user-1");
    expect(value.remainingSteps).toEqual(["delete-d1", "remove-marketing", "delete-auth", "send-email"]);
    expect((put![2] as { metadata?: { createdAt?: string } }).metadata?.createdAt).toBe(value.createdAt);
    // Ordering: tombstone put precedes the destructive profiles delete.
    expect(ops.indexOf("tombstone-put")).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf("profiles-delete")).toBeGreaterThan(ops.indexOf("tombstone-put"));
  });

  it("aborts the wipe entirely when the tombstone write fails (no safety net → no delete)", async () => {
    env.KV_CACHE.put.mockRejectedValueOnce(new Error("kv down"));
    await expect(deleteUserD1Rows("user-1")).rejects.toThrow(/tombstone write failed/);
    expect(coreCalls.find((c) => /DELETE FROM profiles/.test(c.sql))).toBeUndefined();
  });

  it("merges on retry: the original createdAt and seat snapshot win over a post-cascade re-capture", async () => {
    // Simulate the retry-after-partial-wipe state: the tombstone exists (with
    // the pre-wipe seat snapshot) but the seat rows are already cascaded away.
    seatRows = [];
    env.KV_CACHE.get.mockImplementation(async (k: unknown) =>
      k === KEY
        ? JSON.stringify({
            userId: "user-1",
            createdAt: "2026-01-01T00:00:00.000Z",
            remainingSteps: [],
            sponsoredSeats: [{ id: "seat-1", clientUserId: "client-1", startedAt: "2026-05-01T00:00:00.000Z", endedAt: "2026-06-30T00:00:00.000Z" }],
          })
        : null,
    );
    await deleteUserD1Rows("user-1");
    const put = env.KV_CACHE.put.mock.calls.find(([k]) => k === KEY);
    const value = JSON.parse(put![1] as string);
    expect(value.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(value.sponsoredSeats).toHaveLength(1);
    // The grace marker is restored from the tombstone snapshot even though
    // the fresh capture (post-cascade) found nothing.
    const marker = coreCalls.find((c) => /INSERT OR IGNORE INTO sponsored_seats/.test(c.sql));
    expect(marker).toBeDefined();
    expect(marker!.bindings[0]).toBe("seat-1");
  });

  it("delete-auth success clears the tombstone", async () => {
    await deleteAuthUserAndAudit("user-1", "a@b.co");
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(KEY);
  });

  it("idempotent not-found delete-auth also clears the tombstone", async () => {
    deleteUserError = { message: "User not found" };
    const r = await deleteAuthUserAndAudit("user-1", null);
    expect(r.idempotent).toBe(true);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(KEY);
  });

  it("a failed delete-auth leaves the tombstone in place", async () => {
    deleteUserError = { message: "DB connection refused" };
    await expect(deleteAuthUserAndAudit("user-1", null)).rejects.toThrow(/connection refused/);
    expect(env.KV_CACHE.delete.mock.calls.flat()).not.toContain(KEY);
  });

  it("lookup of an already-deleted auth user clears a lingering tombstone", async () => {
    authUser = null;
    const r = await lookupAuthUserForDeletion("user-1");
    expect(r.exists).toBe(false);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(KEY);
  });

  it("hardDeleteUser writes the tombstone during the wipe and clears it after auth deletion", async () => {
    authUser = { id: "user-1", email: "a@b.co" };
    await hardDeleteUser("user-1");
    expect(env.KV_CACHE.put.mock.calls.some(([k]) => k === KEY)).toBe(true);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(KEY);
  });
});

describe("findDueDeletions tombstone drain (LIFE-2)", () => {
  const oldIso   = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h — stale
  const freshIso = new Date().toISOString();                                // just written

  it("re-dispatches stale tombstones, dedupes against profile-due ids, skips fresh ones", async () => {
    dueDeletionIds = [{ id: "u1" }];
    env.KV_CACHE.list.mockResolvedValueOnce({
      keys: [
        { name: "deletion-pending:u1",  metadata: { createdAt: oldIso } },   // also profile-due → dedupe
        { name: "deletion-pending:u9",  metadata: { createdAt: oldIso } },   // errored instance → re-dispatch
        { name: "deletion-pending:u10", metadata: { createdAt: freshIso } }, // healthy in-flight run → skip
      ],
      list_complete: true,
    });
    const ids = await findDueDeletions(10);
    expect(ids).toEqual(["u1", "u9"]);
  });

  it("treats a tombstone without createdAt metadata as stale (fail toward recovery)", async () => {
    env.KV_CACHE.list.mockResolvedValueOnce({
      keys: [{ name: "deletion-pending:u7" }],
      list_complete: true,
    });
    const ids = await findDueDeletions(10);
    expect(ids).toEqual(["u7"]);
  });

  it("degrades to the profiles-only list when the KV listing fails", async () => {
    dueDeletionIds = [{ id: "u1" }];
    env.KV_CACHE.list.mockRejectedValueOnce(new Error("kv down"));
    const ids = await findDueDeletions(10);
    expect(ids).toEqual(["u1"]);
  });
});

describe("coach deletion sponsored-seat grace (LIFE-3)", () => {
  beforeEach(() => {
    seatRows = [{ id: "seat-1", client_user_id: "client-1", started_at: "2026-05-01T00:00:00.000Z" }];
  });

  it("lapses active seats (status + ended_at stamped) BEFORE the profile cascade delete", async () => {
    await deleteUserD1Rows("coach-1");
    const lapse = coreCalls.find((c) => /UPDATE sponsored_seats/.test(c.sql));
    expect(lapse).toBeDefined();
    expect(lapse!.sql).toMatch(/status = 'lapsed'/);
    expect(lapse!.sql).toMatch(/ended_at = \?/);
    expect(lapse!.sql).toMatch(/WHERE coach_id = \? AND status = 'active'/);
    expect(lapse!.bindings[2]).toBe("coach-1");
    expect(ops.indexOf("seats-lapse")).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf("profiles-delete")).toBeGreaterThan(ops.indexOf("seats-lapse"));
  });

  it("busts each sponsored client's gate cache (sponsorship invariant)", async () => {
    await deleteUserD1Rows("coach-1");
    const deletedKeys = env.KV_CACHE.delete.mock.calls.flat().map(String);
    expect(deletedKeys).toContain("sub-gate:client-1");
  });

  it("re-creates a lapsed grace-marker row per covered client AFTER the cascade, anchored on the client's own profile", async () => {
    await deleteUserD1Rows("coach-1");
    const marker = coreCalls.find((c) => /INSERT OR IGNORE INTO sponsored_seats/.test(c.sql));
    expect(marker).toBeDefined();
    expect(marker!.sql).toMatch(/'lapsed'/);
    // FK-satisfiable anchor + client-existence guard (client may be gone too).
    expect(marker!.sql).toMatch(/WHERE EXISTS \(SELECT 1 FROM profiles WHERE id = \?\)/);
    // (id, coach_id=client, client_user_id, started_at, ended_at, exists-guard id)
    expect(marker!.bindings[0]).toBe("seat-1");
    expect(marker!.bindings[1]).toBe("client-1");
    expect(marker!.bindings[2]).toBe("client-1");
    expect(marker!.bindings[3]).toBe("2026-05-01T00:00:00.000Z");
    expect(typeof marker!.bindings[4]).toBe("string"); // stamped ended_at
    expect(marker!.bindings[5]).toBe("client-1");
    expect(ops.indexOf("seats-marker")).toBeGreaterThan(ops.indexOf("profiles-delete"));
  });

  it("captures the seat snapshot into the deletion tombstone (retry survival)", async () => {
    await deleteUserD1Rows("coach-1");
    const put = env.KV_CACHE.put.mock.calls.find(([k]) => k === "deletion-pending:coach-1");
    const value = JSON.parse(put![1] as string);
    expect(value.sponsoredSeats).toEqual([
      expect.objectContaining({ id: "seat-1", clientUserId: "client-1" }),
    ]);
  });

  it("non-coach deletion (no active seats) never touches sponsored_seats directly", async () => {
    seatRows = [];
    await deleteUserD1Rows("user-1");
    expect(coreCalls.find((c) => /UPDATE sponsored_seats/.test(c.sql))).toBeUndefined();
    expect(coreCalls.find((c) => /INSERT OR IGNORE INTO sponsored_seats/.test(c.sql))).toBeUndefined();
  });
});

describe("deleted user's own KV entries (LIFE-7)", () => {
  it("busts profile, gate, and categories caches after the wipe", async () => {
    await deleteUserD1Rows("user-1");
    const deletedKeys = env.KV_CACHE.delete.mock.calls.flat().map(String);
    expect(deletedKeys).toContain("profile:user-1");
    expect(deletedKeys).toContain("sub-gate:user-1");
    expect(mockInvalidateCategories).toHaveBeenCalledWith("user-1", env);
  });
});
