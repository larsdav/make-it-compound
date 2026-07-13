/**
 * lib/referrals.ts — code-format trust boundary, pending-referral stamping,
 * and the reward-grant path (growth WS-9). The webhook suite pins WHEN the
 * grant is called; this suite pins WHAT it does: the atomic claim (cap inside
 * the UPDATE), the per-plan discount shape, the slot-occupied skip vs
 * provider-failure paths (honest copy, admin alert on failure only), and the
 * self-referral block that keeps the program honest.
 */
import { createMockEnv } from "../../__mocks__/cfEnvMock";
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
  isValidReferralCodeFormat,
  recordPendingReferral,
  grantReferralRewardIfEligible,
  applyDeferredReferrerRewards,
  REFERRAL_ANNUAL_CAP,
} from "@/lib/referrals";

const mockEnv = createMockEnv();
const env = mockEnv as unknown as CompoundEnv;

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = mockEnv.DB_CORE._stmt;
  mockEnv.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  stmt.first.mockResolvedValue(null);
});

describe("isValidReferralCodeFormat", () => {
  it("accepts 8-char codes from the unambiguous alphabet", () => {
    expect(isValidReferralCodeFormat("ABCDEFGH")).toBe(true);
    expect(isValidReferralCodeFormat("23456789")).toBe(true);
  });

  it("rejects wrong length, ambiguous chars, and injection junk", () => {
    expect(isValidReferralCodeFormat("")).toBe(false);
    expect(isValidReferralCodeFormat("SHORT")).toBe(false);
    expect(isValidReferralCodeFormat("ABCDEFGHI")).toBe(false); // 9 chars
    expect(isValidReferralCodeFormat("ABCDEFG0")).toBe(false);  // 0 excluded
    expect(isValidReferralCodeFormat("ABCDEFGO")).toBe(false);  // O excluded
    expect(isValidReferralCodeFormat("ABCDEFG1")).toBe(false);  // 1 excluded
    expect(isValidReferralCodeFormat("abcdefgh")).toBe(false);  // lowercase (callers uppercase first)
    expect(isValidReferralCodeFormat("AB'; -- H")).toBe(false);
  });
});

describe("recordPendingReferral", () => {
  const REFERRER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const REFEREE  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("stamps a pending row and fires referral_created", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFERRER }); // code lookup
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });

    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith(env, "referral_created", expect.objectContaining({ userId: REFERRER }));
  });

  it("blocks self-referral (code owner = referee)", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFEREE });
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });

    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(0);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("drops unknown and malformed codes silently", async () => {
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE }); // first() → null
    await recordPendingReferral(env, { code: "not a code", refereeUserId: REFEREE });
    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(0);
  });

  it("does not double-fire analytics when the referee row already exists", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFERRER });
    mockEnv.DB_CORE._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(trackMock).not.toHaveBeenCalled();
  });
});

describe("cap constant", () => {
  it("matches the D2 decision (12/rolling year)", () => {
    expect(REFERRAL_ANNUAL_CAP).toBe(12);
  });
});

// ── Grant path ───────────────────────────────────────────────────────────────

const REFERRER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REFEREE  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface SqlLog { sql: string; binds: unknown[] }

/** SQL-aware harness for the consumer grant queries (twin of the coach one). */
function instrumentGrant(opts: {
  /** Pending referrals row (null = none — renewal / never-referred user). */
  pendingRow?: { id: string; referrer_user_id: string; code: string } | null;
  /** subscriptions rows by user_id. */
  subs?: Record<string, { billing_subscription_ref: string | null; plan: string; status: string } | undefined>;
  /** meta.changes for the claim UPDATE — the cap lives INSIDE its WHERE, so
   *  0 = lost the race OR blocked by the cap. */
  claimChanges?: number;
  /** meta.changes for the follow-up `capped` stamp: 1 = cap-blocked (row was
   *  still pending); 0 = duplicate delivery already claimed it. */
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
    if (lastSql.includes("FROM referrals") && lastSql.includes("referee_user_id = ?")) {
      return opts.pendingRow ?? null;
    }
    if (lastSql.includes("FROM subscriptions")) {
      return opts.subs?.[lastBinds[0] as string] ?? null;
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

describe("grantReferralRewardIfEligible", () => {
  const PENDING = { id: "ref-1", referrer_user_id: REFERRER, code: "ABCDEFGH" };
  const SUBS = {
    [REFEREE]:  { billing_subscription_ref: "sub_referee",  plan: "monthly", status: "active" },
    [REFERRER]: { billing_subscription_ref: "sub_referrer", plan: "annual",  status: "active" },
  };

  it("no-ops with no pending row (renewal / never-referred user)", async () => {
    const log = instrumentGrant({ pendingRow: null });
    await grantReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
    expect(log.find((r) => r.sql.includes("SET status = 'rewarded'"))).toBeUndefined();
  });

  it("claims pending → rewarded and applies each side's OWN plan discount shape", async () => {
    const log = instrumentGrant({ pendingRow: PENDING, subs: SUBS });
    await grantReferralRewardIfEligible(env, REFEREE);

    expect(log.find((r) => r.sql.includes("SET status = 'rewarded'"))).toBeDefined();
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referee", "monthly");
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referrer", "annual");
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([1, 1, "applied", "applied", "ref-1"]);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "referral.rewarded" }));
    expect(trackMock).toHaveBeenCalledWith(env, "referral_rewarded", expect.objectContaining({ userId: REFERRER }));
    // The ANNUAL referrer is promised the prorated 1/12, never "a free billing cycle".
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("annual renewal");
    expect(referrerNotify?.body).not.toContain("next billing cycle is on us");
  });

  it("words the ANNUAL referee's welcome gift as 1/12 off the renewal, not a free cycle", async () => {
    instrumentGrant({
      pendingRow: PENDING,
      subs: { ...SUBS, [REFEREE]: { billing_subscription_ref: "sub_referee", plan: "annual", status: "active" } },
    });
    await grantReferralRewardIfEligible(env, REFEREE);
    const refereeNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; title?: string; body?: string })
      .find((a) => a.userId === REFEREE);
    expect(refereeNotify?.title).toContain("free month");
    expect(refereeNotify?.body).toContain("annual renewal");
  });

  it("is idempotent under duplicate delivery: a lost claim (changes=0, row no longer pending) applies nothing", async () => {
    instrumentGrant({ pendingRow: PENDING, subs: SUBS, claimChanges: 0, cappedChanges: 0 });
    await grantReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("enforces the rolling-year cap INSIDE the claim UPDATE and stamps the blocked row `capped`", async () => {
    const log = instrumentGrant({ pendingRow: PENDING, subs: SUBS, claimChanges: 0, cappedChanges: 1 });
    await grantReferralRewardIfEligible(env, REFEREE);
    const claim = log.find((r) => r.sql.includes("SET status = 'rewarded'"));
    expect(claim!.sql).toContain("COUNT(*)"); // cap is atomic with the claim
    expect(claim!.binds).toContain(REFERRAL_ANNUAL_CAP);
    expect(log.find((r) => r.sql.includes("SET status = 'capped'"))).toBeDefined();
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("skips the referrer side (recorded 0, honest copy) when they hold no live paid sub", async () => {
    const log = instrumentGrant({
      pendingRow: PENDING,
      subs: {
        [REFEREE]:  { billing_subscription_ref: "sub_referee", plan: "monthly", status: "active" },
        [REFERRER]: { billing_subscription_ref: "sub_referrer", plan: "monthly", status: "cancelled" },
      },
    });
    await grantReferralRewardIfEligible(env, REFEREE);
    expect(applyReferralDiscount).toHaveBeenCalledTimes(1);
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([1, 0, "applied", "no_paid_sub", "ref-1"]);
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("once you're on an active paid plan");
  });

  it("skips (recorded 0) when the sub's discount slot is already occupied — honest copy, NO admin alert", async () => {
    const log = instrumentGrant({ pendingRow: PENDING, subs: SUBS, adminId: "admin-1" });
    // Referee side resolves skipped (existing discount); referrer side applies.
    applyReferralDiscount.mockResolvedValueOnce({ applied: false, skippedReason: "existing_discount" });
    await grantReferralRewardIfEligible(env, REFEREE);
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([0, 1, "existing_discount", "applied", "ref-1"]);
    const notified = notifyMock.mock.calls.map((c) => c[0] as { userId?: string; body?: string });
    expect(notified.find((a) => a.userId === REFEREE)?.body).toContain("already carries a discount");
    // A skip is expected behavior, not a failure — no admin alert.
    expect(notified.find((a) => a.userId === "admin-1")).toBeUndefined();
  });

  it("records a failed referee discount without losing the referrer side — and alerts the admin", async () => {
    const log = instrumentGrant({ pendingRow: PENDING, subs: SUBS, adminId: "admin-1" });
    applyReferralDiscount.mockRejectedValueOnce(new Error("paddle 500"));
    await grantReferralRewardIfEligible(env, REFEREE);
    const flagWrite = log.find((r) => r.sql.includes("referee_discount_applied"));
    expect(flagWrite!.binds).toEqual([0, 1, "provider_error", "applied", "ref-1"]);
    // Claim-first means nothing retries — the failure must reach a human.
    const adminNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; dedupeId?: string })
      .find((a) => a.userId === "admin-1");
    expect(adminNotify?.dedupeId).toBe("referral-discount-failed-consumer-ref-1-referee");
    // And the referee is NOT promised a free cycle that never applied.
    const refereeNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFEREE);
    expect(refereeNotify?.body).toContain("snag");
    expect(refereeNotify?.body).not.toContain("on us");
  });
});

// ── Deferred referrer rewards (0136) ─────────────────────────────────────────

/** Harness for the deferred-apply queries (SELECT by referrer_user_id, the
 *  paid-sub lookup, the deferred_claiming claim, and the outcome writes). */
function instrumentDeferred(opts: {
  /** Oldest deferrable row (null = queue empty). */
  queuedRow?: { id: string } | null;
  /** The referrer's subscriptions row. */
  sub?: { billing_subscription_ref: string | null; plan: string; status: string } | null;
  /** meta.changes for the deferred_claiming claim UPDATE. */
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
    if (lastSql.includes("FROM referrals") && lastSql.includes("referrer_user_id = ?")) {
      return opts.queuedRow ?? null;
    }
    if (lastSql.includes("FROM subscriptions")) return opts.sub ?? null;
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

describe("applyDeferredReferrerRewards", () => {
  const SUB = { billing_subscription_ref: "sub_referrer", plan: "monthly", status: "active" };

  it("no-ops with an empty queue", async () => {
    instrumentDeferred({ queuedRow: null, sub: SUB });
    await applyDeferredReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("no-ops (row stays queued) while the referrer still has no paid sub", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: { ...SUB, status: "cancelled" } });
    await applyDeferredReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(log.find((r) => r.sql.includes("'deferred_claiming'"))).toBeUndefined();
  });

  it("claims, applies the queued reward, marks it applied, and notifies the referrer", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB });
    await applyDeferredReferrerRewards(env, REFERRER);

    expect(log.find((r) => r.sql.includes("'deferred_claiming'"))).toBeDefined();
    expect(applyReferralDiscount).toHaveBeenCalledWith("sub_referrer", "monthly");
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([1, "applied", "ref-1"]);
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string; dedupeId?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("has been applied");
    expect(referrerNotify?.dedupeId).toBe("referral-reward-ref-1-referrer-deferred");
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "referral.deferred_reward_applied" }));
  });

  it("words the ANNUAL deferred reward as 1/12 off the renewal", async () => {
    instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: { ...SUB, plan: "annual" } });
    await applyDeferredReferrerRewards(env, REFERRER);
    const referrerNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; body?: string })
      .find((a) => a.userId === REFERRER);
    expect(referrerNotify?.body).toContain("annual renewal");
    expect(referrerNotify?.body).not.toContain("next billing cycle is on us");
  });

  it("is idempotent under concurrent deliveries: a lost claim applies nothing", async () => {
    instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, claimChanges: 0 });
    await applyDeferredReferrerRewards(env, REFERRER);
    expect(applyReferralDiscount).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("re-queues silently (existing_discount, no notification) when the slot is still occupied", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, adminId: "admin-1" });
    applyReferralDiscount.mockResolvedValueOnce({ applied: false, skippedReason: "existing_discount" });
    await applyDeferredReferrerRewards(env, REFERRER);
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([0, "existing_discount", "ref-1"]);
    expect(notifyMock).not.toHaveBeenCalled(); // no spam on every renewal event
  });

  it("stamps provider_error + alerts the admin on a thrown provider call — never auto-retried", async () => {
    const log = instrumentDeferred({ queuedRow: { id: "ref-1" }, sub: SUB, adminId: "admin-1" });
    applyReferralDiscount.mockRejectedValueOnce(new Error("paddle 500"));
    await applyDeferredReferrerRewards(env, REFERRER);
    const outcomeWrite = log.find((r) => r.sql.includes("referrer_discount_applied = ?"));
    expect(outcomeWrite!.binds).toEqual([0, "provider_error", "ref-1"]);
    const adminNotify = notifyMock.mock.calls
      .map((c) => c[0] as { userId?: string; dedupeId?: string })
      .find((a) => a.userId === "admin-1");
    expect(adminNotify?.dedupeId).toBe("referral-discount-failed-consumer-ref-1-referrer");
  });
});
