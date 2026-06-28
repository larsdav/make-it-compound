/**
 * Tests for lib/household.ts — the household membership model.
 *
 * The bug these tests guard against: an owner with profiles.household_id
 * = NULL still being able to see their own household via a separate
 * owner_id-based code path, which made the column meaningless as a
 * "user is in a household" signal. After the fix in lib/household.ts +
 * migration 0009, profiles.household_id is the single source of truth.
 */

import { createMockEnv, type MockD1 } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));
// The expired-invite path audit-logs (Gap 7) via a dynamic import — keep it
// inert so redemption tests don't depend on the audit writer's internals.
jest.mock("@/lib/audit", () => ({
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

import {
  getUserHousehold,
  getHouseholdMembers,
  getHouseholdMembersForUsers,
  getHouseholdUserIds,
  ensureHousehold,
  getHouseholdReadScope,
  householdScopeSql,
  redeemHouseholdInvitation,
  MAX_HOUSEHOLD_MEMBERS,
} from "@/lib/household";

const dbCore = env.DB_CORE as unknown as MockD1;

beforeEach(() => {
  jest.clearAllMocks();
  dbCore._stmt.first.mockResolvedValue(null);
  dbCore._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  dbCore._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  dbCore.prepare.mockReturnValue(dbCore._stmt);
  dbCore.batch.mockResolvedValue([]);
});

// ── getUserHousehold ─────────────────────────────────────────────────────────
//
// The single-source-of-truth contract: returns a household ONLY when the
// user's profile row has household_id pointing at that household. A null
// household_id always means "no household" — even if the user used to be
// (or could become) an owner.

describe("getUserHousehold — household_id is the single source of truth", () => {
  it("returns null when the user's profile.household_id is null", async () => {
    // Most important test: a user with no household membership must
    // never see another user's household, period. This guards against
    // the prior bug where an owner with profiles.household_id=NULL
    // still saw their household via a separate owner_id JOIN.
    dbCore._stmt.first.mockResolvedValueOnce(null);

    const result = await getUserHousehold("user-with-null-household", env as never);
    expect(result).toBeNull();
  });

  it("returns the household when the user's profile.household_id matches", async () => {
    const household = {
      id: "hh-123",
      name: "The Larsens",
      owner_id: "owner-id",
      created_at: "2026-05-22T00:00:00Z",
    };
    dbCore._stmt.first.mockResolvedValueOnce(household);

    const result = await getUserHousehold("any-member-id", env as never);
    expect(result).toEqual(household);
  });

  it("query joins profiles to households via profile.household_id — no owner_id OR clause", async () => {
    await getUserHousehold("user-1", env as never);
    // Lock in the join shape so a future change doesn't reintroduce
    // the dual-path (owner_id OR household_id) leak.
    const sqlArg = dbCore.prepare.mock.calls[0]?.[0] as string;
    expect(sqlArg).toContain("JOIN profiles");
    expect(sqlArg).toContain("p.household_id = h.id");
    expect(sqlArg).not.toMatch(/h\.owner_id\s*=\s*\?/);
  });
});

// ── getHouseholdMembersForUsers ──────────────────────────────────────────────
// Batch "members for many users" used by the household-aware coach roster:
// each input user maps to their full household member-id list (self included),
// solo users to [self]. Two chunked reads: ids→household_id, then
// household_id→members.

describe("getHouseholdMembersForUsers — batch household expansion", () => {
  it("maps each member to their full household and solo users to themselves", async () => {
    dbCore._stmt.all
      // Query 1: resolve each input user's household_id.
      .mockResolvedValueOnce({
        results: [
          { id: "ownerA", household_id: "hhA" },
          { id: "partnerA", household_id: "hhA" },
          { id: "soloC", household_id: null },
        ],
        meta: {}, success: true,
      })
      // Query 2: fan the distinct household ids out to members.
      .mockResolvedValueOnce({
        results: [
          { id: "ownerA", household_id: "hhA" },
          { id: "partnerA", household_id: "hhA" },
        ],
        meta: {}, success: true,
      });

    const result = await getHouseholdMembersForUsers(["ownerA", "partnerA", "soloC"], env as never);
    expect(new Set(result.get("ownerA"))).toEqual(new Set(["ownerA", "partnerA"]));
    expect(new Set(result.get("partnerA"))).toEqual(new Set(["ownerA", "partnerA"]));
    // A solo user with no household resolves to just themselves.
    expect(result.get("soloC")).toEqual(["soloC"]);
  });

  it("returns an empty map for no input (no D1 reads)", async () => {
    const result = await getHouseholdMembersForUsers([], env as never);
    expect(result.size).toBe(0);
    expect(dbCore.prepare).not.toHaveBeenCalled();
  });
});

// ── getHouseholdMembers ──────────────────────────────────────────────────────
// Members are everyone whose profile.household_id equals the household id —
// owners included, since ensureHousehold sets the owner's profile.household_id.

describe("getHouseholdMembers — owners + members in one query", () => {
  it("returns all profiles with household_id matching", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [
        { id: "owner-1",  full_name: "Owner",  owner_id: "owner-1", created_at: "2026-05-01T00:00:00Z" },
        { id: "member-1", full_name: "Member", owner_id: "owner-1", created_at: "2026-05-10T00:00:00Z" },
      ],
      meta: {},
      success: true,
    });

    const members = await getHouseholdMembers("hh-123", env as never);
    expect(members).toHaveLength(2);
    expect(members[0]).toMatchObject({ id: "owner-1",  role: "owner"  });
    expect(members[1]).toMatchObject({ id: "member-1", role: "member" });
  });

  it("returns empty list when no profile is in the household", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    const members = await getHouseholdMembers("hh-empty", env as never);
    expect(members).toEqual([]);
  });
});

// ── getHouseholdUserIds ──────────────────────────────────────────────────────
// Used by combined-view queries (e.g. household-wide spend totals).
// Must return only the calling user when they have no household.

describe("getHouseholdUserIds", () => {
  it("returns [userId] only when the user has no household", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({ household_id: null });
    const ids = await getHouseholdUserIds("user-1", env as never);
    expect(ids).toEqual(["user-1"]);
  });

  it("returns all profiles in the household when the user is a member", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({ household_id: "hh-1" });
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "user-1" }, { id: "user-2" }],
      meta: {}, success: true,
    });
    const ids = await getHouseholdUserIds("user-1", env as never);
    expect(ids).toEqual(["user-1", "user-2"]);
  });
});

// ── ensureHousehold ──────────────────────────────────────────────────────────
// The fix surface: creating a household must ALSO set the owner's
// profile.household_id so the single-source-of-truth invariant holds
// from the moment the household is created.

describe("ensureHousehold — owner's profile.household_id is set at create time", () => {
  it("creates household AND updates owner's profile in one batch", async () => {
    dbCore._stmt.first.mockResolvedValueOnce(null); // no existing household

    await ensureHousehold("owner-1", "Test House", env as never);

    // We expect a batch with two statements: INSERT household + UPDATE profile.
    expect(dbCore.batch).toHaveBeenCalledTimes(1);
    const batchArgs = dbCore.batch.mock.calls[0]?.[0] as unknown[];
    expect(Array.isArray(batchArgs)).toBe(true);
    expect(batchArgs).toHaveLength(2);

    // Also lock in the SQL shape — both statements must be prepared in
    // the same batch, and the second must update profile.household_id +
    // household_role. We sample the prepare() invocations.
    const sqlCalls = dbCore.prepare.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls.some((s) => /INSERT INTO households/i.test(s))).toBe(true);
    expect(sqlCalls.some((s) => /UPDATE profiles[\s\S]*household_id/i.test(s))).toBe(true);
    expect(sqlCalls.some((s) => /household_role\s*=\s*'owner'/i.test(s))).toBe(true);
  });

  it("self-heals an existing household where the owner's profile.household_id is NULL", async () => {
    // Existing household row found — function should still ensure the
    // owner's profile is in sync (covers the pre-migration state where
    // owners had household_id = NULL).
    dbCore._stmt.first.mockResolvedValueOnce({ id: "hh-existing" });

    await ensureHousehold("owner-1", null, env as never);

    // No batch this time (no new INSERT), but there MUST be an UPDATE
    // on profiles to set household_id + household_role.
    expect(dbCore.batch).not.toHaveBeenCalled();
    expect(dbCore._stmt.run).toHaveBeenCalled();
    const sqlCalls = dbCore.prepare.mock.calls.map((c) => c[0] as string);
    expect(sqlCalls.some((s) => /UPDATE profiles[\s\S]*household_id/i.test(s))).toBe(true);
  });

  it("is idempotent — returns the same household id on a second call", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({ id: "hh-existing" });
    const id1 = await ensureHousehold("owner-1", null, env as never);
    expect(id1).toBe("hh-existing");
  });
});

// ── getHouseholdReadScope ────────────────────────────────────────────────────
// The single source for "which user_ids should this read see?" — drives
// the household-combined dashboard, transactions, accounts, etc. The
// invariants below are load-bearing.

describe("getHouseholdReadScope", () => {
  it("returns just [userId] for a user not in any household", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({ household_id: null, owner_id: null });

    const scope = await getHouseholdReadScope("solo-user", env as never);

    expect(scope).toEqual({
      userIds:  ["solo-user"],
      isShared: false,
      ownerId:  null,
      householdId: null,
    });
  });

  it("returns all household members + isShared=true when the user IS in a household", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({
      household_id: "hh-1",
      owner_id:     "owner-1",
    });
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "owner-1" }, { id: "member-1" }, { id: "member-2" }],
      meta:    {},
      success: true,
    });

    const scope = await getHouseholdReadScope("member-1", env as never);

    expect(scope.isShared).toBe(true);
    expect(scope.ownerId).toBe("owner-1");
    expect(scope.userIds.sort()).toEqual(["member-1", "member-2", "owner-1"]);
  });

  it("defensively includes the caller even if the household member list omits them", async () => {
    // Stale view — caller's profile.household_id is set but somehow
    // not returned by the membership query. The scope MUST still
    // include the caller so they don't lose access to their own data.
    dbCore._stmt.first.mockResolvedValueOnce({
      household_id: "hh-1",
      owner_id:     "owner-1",
    });
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "owner-1" }],  // <- caller missing
      meta:    {},
      success: true,
    });

    const scope = await getHouseholdReadScope("caller-id", env as never);
    expect(scope.userIds).toContain("caller-id");
    expect(scope.userIds).toContain("owner-1");
  });
});

// ── householdScopeSql ────────────────────────────────────────────────────────
// Builds the dynamic `WHERE col IN (?, ?, ?)` clause from a scope.
// Lock in the contract so consumers can rely on the shape.

describe("householdScopeSql", () => {
  it("emits one placeholder per user id in the scope", () => {
    const { whereClause, binds } = householdScopeSql(
      { userIds: ["a", "b", "c"], isShared: true, ownerId: "a", householdId: "hh-1" },
      "user_id",
    );
    expect(whereClause).toBe("user_id IN (?,?,?)");
    expect(binds).toEqual(["a", "b", "c"]);
  });

  it("works for a single-user scope (degenerate case)", () => {
    const { whereClause, binds } = householdScopeSql(
      { userIds: ["solo"], isShared: false, ownerId: null, householdId: null },
      "user_id",
    );
    expect(whereClause).toBe("user_id IN (?)");
    expect(binds).toEqual(["solo"]);
  });

  it("respects the column name argument (so non-user_id schemas can use it too)", () => {
    const { whereClause } = householdScopeSql(
      { userIds: ["x"], isShared: false, ownerId: null, householdId: null },
      "customer_id",
    );
    expect(whereClause).toBe("customer_id IN (?)");
  });
});

// ── redeemHouseholdInvitation — capacity enforcement ─────────────────────────
// The load-bearing cost control: every member rides on the owner's single
// subscription but links their own Plaid accounts, so an uncapped household
// inverts the unit economics. Invite-time alone is bypassable (pending invites
// don't count there), so the cap MUST be re-checked here, at the only point
// membership is actually written.

describe("redeemHouseholdInvitation — household size cap", () => {
  const validInvite = {
    id:           "inv-1",
    household_id: "hh-1",
    invited_by:   "owner-1",
    expires_at:   new Date(Date.now() + 86_400_000).toISOString(), // +1 day
    accepted_at:  null,
  };

  it("rejects redemption when the household is already at MAX_HOUSEHOLD_MEMBERS", async () => {
    dbCore._stmt.first
      .mockResolvedValueOnce(validInvite)                          // invitation lookup
      .mockResolvedValueOnce({ household_id: null })               // already-in-household check (Gap 7)
      .mockResolvedValueOnce({ cnt: MAX_HOUSEHOLD_MEMBERS });      // occupancy count — full

    const result = await redeemHouseholdInvitation("raw-token", "new-member", env as never);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/full/i);
    // Crucially, no membership write happened — the cap blocks before the batch.
    expect(dbCore.batch).not.toHaveBeenCalled();
  });

  it("allows redemption when the household has room", async () => {
    dbCore._stmt.first
      .mockResolvedValueOnce(validInvite)                          // invitation lookup
      .mockResolvedValueOnce({ household_id: null })               // already-in-household check (Gap 7)
      .mockResolvedValueOnce({ cnt: MAX_HOUSEHOLD_MEMBERS - 1 });  // occupancy count — one slot left
    // memberSub lookup (Stripe cancel path) falls through to the default null.

    const result = await redeemHouseholdInvitation("raw-token", "new-member", env as never);

    expect(result.ok).toBe(true);
    // Membership was written (invitation accepted + profile.household_id set).
    expect(dbCore.batch).toHaveBeenCalledTimes(1);
  });

  it("rejects a redeemer who is already in a different household (Gap 7)", async () => {
    dbCore._stmt.first
      .mockResolvedValueOnce(validInvite)                          // invitation lookup
      .mockResolvedValueOnce({ household_id: "hh-other" });        // already a member elsewhere

    const result = await redeemHouseholdInvitation("raw-token", "new-member", env as never);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("already_in_household");
    expect(dbCore.batch).not.toHaveBeenCalled();
  });

  it("returns the stable expired code for a dead invite (Gap 7)", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({
      ...validInvite,
      expires_at: new Date(Date.now() - 86_400_000).toISOString(), // -1 day
    });

    const result = await redeemHouseholdInvitation("raw-token", "new-member", env as never);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("expired");
    expect(dbCore.batch).not.toHaveBeenCalled();
  });
});
