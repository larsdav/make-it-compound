/**
 * syncAppleSubscription — the sole writer of billing_provider='apple' rows.
 *
 * The Server API layer is mocked (plain AppleSubscriptionState objects), so
 * this suite pins the D1/invariant behavior: correlation ladder,
 * single-writer conflict guard (both the refusal and the legitimate
 * bootstrap-trial takeover incl. comp clearing), entitlement_lost_at
 * semantics, the bundled-access-guarded churn teardown, past_due notify,
 * reactivation, and the NO-REFERRAL contract.
 */

const appleIapConfig = jest.fn();
const fetchAppleSubscriptionState = jest.fn();
jest.mock("@/lib/billing/apple/server-api", () => ({
  appleIapConfig: (...a: unknown[]) => appleIapConfig(...a),
  fetchAppleSubscriptionState: (...a: unknown[]) => fetchAppleSubscriptionState(...a),
  AppleApiError: class AppleApiError extends Error {},
}));

const invalidateHouseholdGateCaches = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/subscription", () => ({
  invalidateHouseholdGateCaches: (...a: unknown[]) => invalidateHouseholdGateCaches(...a),
}));

const isEntitledToApp = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/billing/entitlement", () => ({
  isEntitledToApp: (...a: unknown[]) => isEntitledToApp(...a),
}));

const revokeAllUserPlaidItems = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/plaid/revoke", () => ({
  revokeAllUserPlaidItems: (...a: unknown[]) => revokeAllUserPlaidItems(...a),
}));

const applyCancellationLifecycle = jest.fn().mockResolvedValue(undefined);
const applyReactivationLifecycle = jest.fn().mockResolvedValue({ expired: false, needsPlaidReconnect: false });
jest.mock("@/lib/billing/cancellation-lifecycle", () => ({
  applyCancellationLifecycle: (...a: unknown[]) => applyCancellationLifecycle(...a),
  applyReactivationLifecycle: (...a: unknown[]) => applyReactivationLifecycle(...a),
}));

const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

// Referral grants must NEVER be reachable from the Apple path — mock the
// module so any import would be visible.
const grantReferralRewardIfEligible = jest.fn();
jest.mock("@/lib/referrals", () => ({
  grantReferralRewardIfEligible: (...a: unknown[]) => grantReferralRewardIfEligible(...a),
  applyDeferredReferrerRewards: jest.fn(),
}));

// ── D1 fake ────────────────────────────────────────────────────────────────

interface Run { sql: string; binds: unknown[] }
let runs: Run[] = [];
let firstRouter: (sql: string, binds: unknown[]) => unknown = () => null;

function makeDb() {
  return {
    prepare: (sql: string) => {
      const stmt = {
        binds: [] as unknown[],
        bind(...b: unknown[]) { stmt.binds = b; return stmt; },
        async first() { return firstRouter(sql, stmt.binds); },
        async run() { runs.push({ sql, binds: stmt.binds }); return { success: true, meta: { changes: 1 } }; },
        async all() { return { results: [], success: true, meta: {} }; },
      };
      return stmt;
    },
  };
}

const emailQueueSend = jest.fn().mockResolvedValue(undefined);
const env = {
  DB_CORE: makeDb(),
  KV_CACHE: {},
  EMAIL_QUEUE: { send: (...a: unknown[]) => emailQueueSend(...a) },
} as never;

type RouterRows = {
  rowByRef?: { user_id: string } | null;
  profile?: { id: string } | null;
  userRow?: {
    user_id: string;
    billing_provider: string;
    billing_subscription_ref: string | null;
    status: string;
    plan: string | null;
  } | null;
};

function routeRows(rows: RouterRows) {
  firstRouter = (sql) => {
    if (sql.includes("WHERE billing_subscription_ref")) return rows.rowByRef ?? null;
    if (sql.includes("FROM profiles WHERE id")) return rows.profile ?? null;
    if (sql.includes("FROM subscriptions WHERE user_id")) return rows.userRow ?? null;
    return null;
  };
}

const OTID = "200001";

function stateOf(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    environment: "Production",
    originalTransactionId: OTID,
    productId: "com.makeitcompound.app.plus.monthly",
    status: 1,
    expiresDateMs: 1800000000000,
    purchaseDateMs: 1799000000000,
    appAccountToken: "user-1",
    ownershipType: "PURCHASED",
    autoRenewStatus: 1,
    revocationDateMs: null,
    ...overrides,
  };
}

const insertRun = () => runs.find((r) => r.sql.includes("INSERT INTO subscriptions"));

async function loadSync() {
  return (await import("@/lib/billing/apple/sync"));
}

beforeEach(() => {
  jest.clearAllMocks();
  runs = [];
  routeRows({});
  appleIapConfig.mockReturnValue({
    issuerId: "i", keyId: "k", privateKeyPem: "p",
    bundleId: "com.makeitcompound.app", primaryEnv: "sandbox",
  });
  isEntitledToApp.mockResolvedValue(false);
});

describe("mapAppleStatus", () => {
  it.each([
    [1, "active"],
    [2, "cancelled"],
    [3, "past_due"],
    [4, "active"],
    [5, "cancelled"],
    [99, "cancelled"], // unknown revokes cleanly, never grants
  ])("maps Apple status %i → %s", async (apple, local) => {
    const { mapAppleStatus } = await loadSync();
    expect(mapAppleStatus(apple as number)).toBe(local);
  });
});

describe("syncAppleSubscription", () => {
  it("throws when the Apple config is absent (routes gate on this first)", async () => {
    appleIapConfig.mockReturnValue(null);
    const { syncAppleSubscription } = await loadSync();
    await expect(syncAppleSubscription(env, OTID)).rejects.toThrow("apple_iap_not_configured");
  });

  it("returns not_found when neither environment knows the transaction", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(null);
    const { syncAppleSubscription } = await loadSync();
    expect(await syncAppleSubscription(env, OTID)).toEqual({ outcome: "not_found" });
    expect(insertRun()).toBeUndefined();
  });

  it("drops an unclassified product without writing (unknown_product)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ productId: "com.evil.other" }));
    const { syncAppleSubscription } = await loadSync();
    expect(await syncAppleSubscription(env, OTID)).toEqual({
      outcome: "unknown_product",
      productId: "com.evil.other",
    });
    expect(insertRun()).toBeUndefined();
  });

  it("refuses FAMILY_SHARED entitlements (sharing is off by decision)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ ownershipType: "FAMILY_SHARED" }));
    const { syncAppleSubscription } = await loadSync();
    expect(await syncAppleSubscription(env, OTID)).toEqual({ outcome: "family_shared" });
    expect(insertRun()).toBeUndefined();
  });

  it("verify path: refuses a transaction whose appAccountToken is a different user", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ appAccountToken: "user-1" }));
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID, { authenticatedUserId: "user-2" });
    expect(res).toEqual({ outcome: "wrong_account" });
    expect(insertRun()).toBeUndefined();
  });

  it("verify path: refuses when the subscription row is already bound to another user", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ appAccountToken: null }));
    routeRows({ rowByRef: { user_id: "user-1" } });
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID, { authenticatedUserId: "user-2" });
    expect(res).toEqual({ outcome: "wrong_account" });
  });

  it("webhook path: correlates via appAccountToken only when a real profile exists", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: { id: "user-1" } });
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID);
    expect(res).toMatchObject({ outcome: "written", userId: "user-1", status: "active", tier: "plus" });
  });

  it("webhook path: unmatched when the appAccountToken matches no profile", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: null });
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID);
    expect(res).toEqual({ outcome: "unmatched", originalTransactionId: OTID });
    expect(insertRun()).toBeUndefined();
  });

  it("REFUSES to overwrite a LIVE ref-carrying Paddle row (provider_conflict)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: "sub_live", status: "active", plan: "monthly" },
    });
    const { syncAppleSubscription } = await loadSync();
    expect(await syncAppleSubscription(env, OTID)).toEqual({ outcome: "provider_conflict", userId: "user-1" });
    expect(insertRun()).toBeUndefined();
  });

  it("takes over the bootstrap card-free trial row and clears comp columns", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: null, status: "trialing", plan: "free_trial" },
    });
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID);
    expect(res).toMatchObject({ outcome: "written", created: false });

    const ins = insertRun();
    expect(ins).toBeDefined();
    // Single-writer hygiene mirrored from the Paddle upsert.
    expect(ins!.sql).toContain("billing_provider         = 'apple'");
    expect(ins!.sql).toContain("comp_reason              = NULL");
    expect(ins!.sql).toContain("entitlement_lost_at");
    // Binds: id, userId, customerRef(token), subRef(OTID), plan, tier, status, periodEnd, cancelledAt, cape, cancelAt
    expect(ins!.binds[1]).toBe("user-1");
    expect(ins!.binds[3]).toBe(OTID);
    expect(ins!.binds[4]).toBe("monthly");
    expect(ins!.binds[5]).toBe("plus");
    expect(ins!.binds[6]).toBe("active");
    expect(invalidateHouseholdGateCaches).toHaveBeenCalledWith(env, "user-1");
  });

  it("takes over a lapsed Paddle row (win-back through the App Store) and runs reactivation", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: "sub_old", status: "cancelled", plan: "monthly" },
    });
    const { syncAppleSubscription } = await loadSync();
    const res = await syncAppleSubscription(env, OTID);
    expect(res).toMatchObject({ outcome: "written" });
    expect(applyReactivationLifecycle).toHaveBeenCalledWith(env, "user-1");
  });

  it("maps cancel-at-period-end from autoRenewStatus=0 while active", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ autoRenewStatus: 0 }));
    routeRows({ profile: { id: "user-1" } });
    const { syncAppleSubscription } = await loadSync();
    await syncAppleSubscription(env, OTID);
    const ins = insertRun()!;
    expect(ins.binds[9]).toBe(1); // cancel_at_period_end
    expect(ins.binds[10]).toBe(new Date(1800000000000).toISOString()); // cancel_at
  });

  it("entering past_due notifies with App-Store-appropriate copy (no web steering)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ status: 3 }));
    routeRows({
      rowByRef: { user_id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "apple", billing_subscription_ref: OTID, status: "active", plan: "monthly" },
    });
    const { syncAppleSubscription } = await loadSync();
    await syncAppleSubscription(env, OTID);
    expect(notify).toHaveBeenCalledTimes(1);
    const arg = notify.mock.calls[0][0] as { dedupeId: string; body: string };
    expect(arg.dedupeId).toContain(`payment-failed-apple-${OTID}`);
    expect(arg.body).toContain("App Store");
    expect(arg.body).not.toContain("makeitcompound.com");
  });

  it("entering cancelled runs the churn teardown when NOT otherwise entitled", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ status: 2 }));
    routeRows({
      rowByRef: { user_id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "apple", billing_subscription_ref: OTID, status: "active", plan: "monthly" },
    });
    isEntitledToApp.mockResolvedValue(false);
    const { syncAppleSubscription } = await loadSync();
    await syncAppleSubscription(env, OTID);
    // ownSub excluded — only OTHER coverage counts.
    expect(isEntitledToApp).toHaveBeenCalledWith(env, "user-1", null);
    expect(revokeAllUserPlaidItems).toHaveBeenCalledWith("user-1", "subscription_cancelled");
    expect(applyCancellationLifecycle).toHaveBeenCalledWith(env, "user-1");
    expect(emailQueueSend).toHaveBeenCalledWith({ type: "subscription_cancelled", userId: "user-1" });
  });

  it("entering cancelled SKIPS the teardown when still covered (bundled-access guard)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf({ status: 2 }));
    routeRows({
      rowByRef: { user_id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "apple", billing_subscription_ref: OTID, status: "active", plan: "monthly" },
    });
    isEntitledToApp.mockResolvedValue(true);
    const { syncAppleSubscription } = await loadSync();
    await syncAppleSubscription(env, OTID);
    expect(revokeAllUserPlaidItems).not.toHaveBeenCalled();
    expect(applyCancellationLifecycle).not.toHaveBeenCalled();
    expect(emailQueueSend).not.toHaveBeenCalled();
    // The row itself was still marked cancelled — single writer unaffected.
    expect(insertRun()).toBeDefined();
  });

  it("NEVER calls the referral grant (Apple subs can't carry Paddle discounts)", async () => {
    fetchAppleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: { id: "user-1" } });
    const { syncAppleSubscription } = await loadSync();
    await syncAppleSubscription(env, OTID);
    expect(grantReferralRewardIfEligible).not.toHaveBeenCalled();
  });
});
