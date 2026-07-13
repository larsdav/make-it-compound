/**
 * lib/coach/referrals.ts — the coach-refers-coach loop (B2B twin of
 * lib/referrals.ts, 2026-07-09). Pins:
 *
 *   • stamping guards: self-referral block, non-approved-coach referrer
 *     dropped, already-approved-coach referee dropped, unknown codes dropped
 *   • code-generation REUSE: stats codes come from the shared
 *     `referral_codes` table via ensureReferralCode — never a second code space
 *   • the grant path: pending-only claim-first (renewals/duplicate deliveries
 *     are no-ops), the rolling-year cap, and the "monthly" (100%-off)
 *     provider.applyReferralDiscount shape on BOTH sides (coach plans are
 *     monthly-only)
 */
import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const notifyMock = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notifyMock(...a) }));
const trackMock = jest.fn();
jest.mock("@/lib/analytics/track", () => ({ track: (...a: unknown[]) => trackMock(...a) }));
const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => auditMock(...a) }));
const applyReferralDiscount = jest.fn().mockResolvedValue({ applied: true });
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => ({ applyReferralDiscount: (...a: unknown[]) => applyReferralDiscount(...a) }),
}));

import {
  recordPendingCoachReferral,
  getCoachReferralStats,
  grantCoachReferralRewardIfEligible,
  applyDeferredCoachReferrerRewards,
  COACH_REFERRAL_ANNUAL_CAP,
} from "@/lib/coach/referrals";

const mockEnv = createMockEnv();
const env = mockEnv as unknown as CompoundEnv;

const REFERRER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REFEREE  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface SqlLog { sql: string; binds: unknown[] }

/** SQL-aware harness for the coach-referral queries. */
function instrument(opts: {
  /** referral_codes owner for getReferrerByCode (null = unknown code). */
  codeOwner?: string | null;
  /** Is the REFERRER an approved coach? */
  referrerApproved?: boolean;
  /** Is the REFEREE already an approved coach? */
  refereeApproved?: boolean;
  /** Pending coach_referrals row for the grant path (null = none). */
  pendingRow?: { id: string; referrer_user_id: string; code: string } | null;
  /** coach_subscriptions rows by coach_id. */
  coachSubs?: Record<string, { billing_subscription_ref: string | null; status: string } | undefined>;
  /** meta.changes returned by the claim UPDATE — the cap now lives INSIDE the
   *  claim's WHERE, so 0 = lost the race OR blocked by the cap. */
  claimChanges?: number;
  /** meta.changes for the follow-up `capped` stamp: 1 = the row was still
   *  pending (cap-blocked claim); 0 = a duplicate delivery already claimed it. */
  cappedChanges?: number;
  /** Admin profile id resolved for the discount-failure alert (null = none). */
  adminId?: string | null;
} = {}): SqlLog[] {
  const log: SqlLog[] = [];
  const stmt = mockEnv.DB_CORE._stmt;
  let lastSql = "";
  let lastBinds: unknown[] = [];
  mockEnv.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM referral_codes") && lastSql.includes("WHERE code")) {
      return opts.codeOwner ? { user_id: opts.codeOwner } : null;
    }
    if (lastSql.includes("FROM referral_codes") && lastSql.includes("WHERE user_id")) {
      return { code: "ABCDEFGH" }; // shared code table — ensureReferralCode reuse
    }
    if (lastSql.includes("FROM coach_profiles")) {
      const id = lastBinds[0];
      if (id === REFERRER) return opts.referrerApproved !== false ? { ok: 1 } : null;
      return opts.refereeApproved ? { ok: 1 } : null;
    }
    if (lastSql.includes("FROM coach_referrals") && lastSql.includes("referee_user_id = ?")) {
      return opts.pendingRow ?? null;
    }
    if (lastSql.includes("SUM(CASE") && lastSql.includes("FROM coach_referrals")) {
      return { total: 6, pending: 2, rewarded: 3, rewarded_year: 1 };
    }
    if (lastSql.includes("FROM coach_subscriptions")) {
      return opts.coachSubs?.[lastBinds[0] as string] ?? null;
    }
    if (lastSql.includes("FROM profiles") && lastSql.includes("role = 'admin'")) {
      return opts.adminId ? { id: opts.adminId } : null;
    }
    return null;
  });
  stmt.run.mockImplementation(async () => {
    log.push({ sql: lastSql, binds: [...lastBinds] });
    const changes = lastSql.includes("SET status = 'rewarded'")
      ? (opts.claimChanges ?? 1)
      : lastSql.includes("SET status = 'capped'")
        ? (opts.cappedChanges ?? 0)
        : 1;
    return { success: true, meta: { changes } };
  });
  return log;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("recordPendingCoachReferral", () => {
  it("stamps a pending row and fires referral_created with the coach audience", async () => {
    const log = instrument({ codeOwner: REFERRER, referrerApproved: true, refereeApproved: false });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });

    const insert = log.find((r) => r.sql.includes("INSERT OR IGNORE INTO coach_referrals"));
    expect(insert).toBeDefined();
    expect(insert!.binds[1]).toBe(REFERRER);
    expect(insert!.binds[2]).toBe(REFEREE);
    expect(trackMock).toHaveBeenCalledWith(env, "referral_created", expect.objectContaining({
      userId: REFERRER, coachId: REFERRER, metadata: { audience: "coach" },
    }));
  });

  it("blocks self-referral (code owner = referee)", async () => {
    const log = instrument({ codeOwner: REFEREE });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(log.find((r) => r.sql.includes("INSERT OR IGNORE INTO coach_referrals"))).toBeUndefined();
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("drops a code whose owner is NOT an approved coach (consumer code in the coach funnel)", async () => {
    const log = instrument({ codeOwner: REFERRER, referrerApproved: false });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(log.find((r) => r.sql.includes("INSERT OR IGNORE INTO coach_referrals"))).toBeUndefined();
  });

  it("blocks referring someone who is already an approved coach", async () => {
    const log = instrument({ codeOwner: REFERRER, referrerApproved: true, refereeApproved: true });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(log.find((r) => r.sql.includes("INSERT OR IGNORE INTO coach_referrals"))).toBeUndefined();
  });

  it("drops unknown and malformed codes silently", async () => {
    const log = instrument({ codeOwner: null });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    await recordPendingCoachReferral(env, { code: "not a code", refereeUserId: REFEREE });
    expect(log.find((r) => r.sql.includes("INSERT OR IGNORE INTO coach_referrals"))).toBeUndefined();
  });

  it("does not double-fire analytics when the referee row already exists", async () => {
    instrument({ codeOwner: REFERRER, referrerApproved: true });
    const stmt = mockEnv.DB_CORE._stmt;
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    await recordPendingCoachReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(trackMock).not.toHaveBeenCalled();
  });
});

describe("getCoachReferralStats — code generation reuse", () => {
  it("returns the code from the SHARED referral_codes table (ensureReferralCode path)", async () => {
    instrument({});
    const stats = await getCoachReferralStats(env, REFERRER);
    expect(stats.code).toBe("ABCDEFGH");
    expect(stats).toMatchObject({ totalCount: 6, pendingCount: 2, rewardedCount: 3, rewardedThisYear: 1, cap: COACH_REFERRAL_ANNUAL_CAP });
    // The code lookup hit referral_codes (the consumer program's table) —
    // never a coach-only code space.
    const sqls = mockEnv.DB_CORE.prepare.mock.calls.map((c: unknown[]) => c[0] as string);
    expect(sqls.some((s: string) => s.includes("FROM referral_codes"))).toBe(true);
  });
});

describe("grantCoachReferralRewardIfEligible", () => {
  const PENDING = { id: "ref-1", referrer_user_id: REFERRER, code: "ABCDEFGH" };
  const SUBS = {
    [REFEREE]:  { billing_subscription_ref: "sub_referee",  status: "active" },
    [REFERRER]: { billing_subscription_ref: "sub_referrer", status: "active" },
  };

  it("no-ops with no pending row (renewal / never-referred coach)", async () => {
    const log = instrument({ pendingRow: null });
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
    expect(log.find((r) => r.sql.includes("SET status = 'rewarded'"))).toBeUndefined();
  });

  it("claims pending → rewarded and applies a MONTHLY (100%-off) discount to BOTH coach subs", async () => {
    const log = instrument({ pendingRow: PENDING, coachSubs: SUBS });
    await grantCoachReferralRewardIfEligible(env, REFEREE);

    expect(log.find((r) => r.sql.includes("SET status = 'rewarded'"))).toBeDefined();
    // Coach plans are monthly-only → always the "monthly" discount shape.
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referee", "monthly");
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referrer", "monthly");
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([1, 1, "applied", "applied", "ref-1"]);
    // Both coaches notified; audit + analytics fired.
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ userId: REFERRER }), env);
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ userId: REFEREE }), env);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "coach_referral.rewarded" }));
    expect(trackMock).toHaveBeenCalledWith(env, "referral_rewarded", expect.objectContaining({
      userId: REFERRER, metadata: { audience: "coach" },
    }));
  });

  it("is idempotent under duplicate delivery: a lost claim (changes=0, row no longer pending) applies nothing", async () => {
    instrument({ pendingRow: PENDING, coachSubs: SUBS, claimChanges: 0, cappedChanges: 0 });
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("enforces the rolling-year cap INSIDE the claim UPDATE and stamps the blocked row `capped`", async () => {
    // claimChanges 0 + cappedChanges 1 = the cap subquery blocked the claim
    // while the row stayed pending (vs a duplicate delivery, where the capped
    // stamp also writes nothing).
    const log = instrument({ pendingRow: PENDING, coachSubs: SUBS, claimChanges: 0, cappedChanges: 1 });
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    const claim = log.find((r) => r.sql.includes("SET status = 'rewarded'"));
    expect(claim!.sql).toContain("COUNT(*)"); // cap is atomic with the claim
    expect(claim!.binds).toContain(COACH_REFERRAL_ANNUAL_CAP);
    expect(log.find((r) => r.sql.includes("SET status = 'capped'"))).toBeDefined();
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("skips the referrer side (recorded as 0) when the referrer's coach sub has lapsed", async () => {
    const log = instrument({
      pendingRow: PENDING,
      coachSubs: {
        [REFEREE]:  { billing_subscription_ref: "sub_referee", status: "active" },
        [REFERRER]: { billing_subscription_ref: "sub_referrer", status: "cancelled" },
      },
    });
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).toHaveBeenCalledTimes(1);
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referee", "monthly");
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([1, 0, "applied", "no_paid_sub", "ref-1"]);
    // The referrer is still told, with the "once you're on an active coach
    // plan" copy variant.
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("once you're on an active coach plan");
  });

  it("records a failed referee discount without losing the referrer side — and alerts the admin", async () => {
    const log = instrument({ pendingRow: PENDING, coachSubs: SUBS, adminId: "admin-1" });
    applyReferralDiscount.mockRejectedValueOnce(new Error("paddle 500"));
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([0, 1, "provider_error", "applied", "ref-1"]);
    // Claim-first means nothing retries — the failure must reach a human.
    const adminNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; dedupeId?: string })
      .find((a) => a.userId === "admin-1");
    expect(adminNotify?.dedupeId).toBe("referral-discount-failed-coach-ref-1-referee");
    // And the referee is NOT promised a free month that never applied.
    const refereeNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFEREE);
    expect(refereeNotify?.body).toContain("snag");
    expect(refereeNotify?.body).not.toContain("on us");
  });

  it("skips (recorded 0) when the sub's discount slot is already occupied — honest copy, NO admin alert", async () => {
    const log = instrument({ pendingRow: PENDING, coachSubs: SUBS, adminId: "admin-1" });
    // Referee side resolves skipped (existing discount); referrer side applies.
    applyReferralDiscount.mockResolvedValueOnce({ applied: false, skippedReason: "existing_discount" });
    await grantCoachReferralRewardIfEligible(env, REFEREE);
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([0, 1, "existing_discount", "applied", "ref-1"]);
    const notified = notifyMock.mock.calls.map((c) => c[0] as { userId?: string; body?: string });
    expect(notified.find((a) => a.userId === REFEREE)?.body).toContain("already carries a discount");
    // A skip is expected behavior, not a failure — no admin alert.
    expect(notified.find((a) => a.userId === "admin-1")).toBeUndefined();
  });

  it("mirrors the consumer cap constant (12/rolling year)", () => {
    expect(COACH_REFERRAL_ANNUAL_CAP).toBe(12);
  });
});

// ── Deferred referrer rewards (0136) — coach twin ────────────────────────────

/** Harness for the coach deferred-apply queries. */
function instrumentDeferred(opts: {
  queuedRow?: { id: string } | null;
  sub?: { billing_subscription_ref: string | null; status: string } | null;
  claimChanges?: number;
  adminId?: string | null;
} = {}): SqlLog[] {
  const log: SqlLog[] = [];
  const stmt = mockEnv.DB_CORE._stmt;
  let lastSql = "";
  let lastBinds: unknown[] = [];
  mockEnv.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM coach_referrals") && lastSql.includes("referrer_user_id = ?")) {
      return opts.queuedRow ?? null;
    }
    if (lastSql.includes("FROM coach_subscriptions")) return opts.sub ?? null;
    if (lastSql.includes("FROM profiles") && lastSql.includes("role = 'admin'")) {
      return opts.adminId ? { id: opts.adminId } : null;
    }
    return null;
  });
  stmt.run.mockImplementation(async () => {
    log.push({ sql: lastSql, binds: [...lastBinds] });
    const changes = lastSql.includes("'deferred_claiming'") ? (opts.claimChanges ?? 1) : 1;
    return { success: true, meta: { changes } };
  });
  return log;
}

describe("applyDeferredCoachReferrerRewards", () => {
  const SUB = { billing_subscription_ref: "sub_referrer", status: "active" };

  it("no-ops with an empty queue", async () => {
    instrumentDeferred({ queuedRow: null, sub: SUB });
    await applyDeferredCoachReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("no-ops (row stays queued) while the coach has no live sub", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: { ...SUB, status: "cancelled" } });
    await applyDeferredCoachReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(log.find((r) => r.sql.includes("'deferred_claiming'"))).toBeUndefined();
  });

  it("claims, applies the MONTHLY discount, marks applied, and notifies the coach", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB });
    await applyDeferredCoachReferrerRewards(env, REFERRER);

    expect(log.find((r) => r.sql.includes("'deferred_claiming'"))).toBeDefined();
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referrer", "monthly");
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([1, "applied", "ref-1"]);
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string; dedupeId?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("has been applied");
    expect(referrerNotify?.dedupeId).toBe("coach-referral-reward-ref-1-referrer-deferred");
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "coach_referral.deferred_reward_applied" }));
  });

  it("is idempotent under concurrent deliveries: a lost claim applies nothing", async () => {
    instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, claimChanges: 0 });
    await applyDeferredCoachReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("re-queues silently (existing_discount, no notification) when the slot is still occupied", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, adminId: "admin-1" });
    applyReferralDiscount.mockResolvedValueOnce({ applied: false, skippedReason: "existing_discount" });
    await applyDeferredCoachReferrerRewards(env, REFERRER);
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([0, "existing_discount", "ref-1"]);
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("stamps provider_error + alerts the admin on a thrown provider call — never auto-retried", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, adminId: "admin-1" });
    applyReferralDiscount.mockRejectedValueOnce(new Error("paddle 500"));
    await applyDeferredCoachReferrerRewards(env, REFERRER);
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([0, "provider_error", "ref-1"]);
    const adminNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; dedupeId?: string })
      .find((a) => a.userId === "admin-1");
    expect(adminNotify?.dedupeId).toBe("referral-discount-failed-coach-ref-1-referrer");
  });
});
