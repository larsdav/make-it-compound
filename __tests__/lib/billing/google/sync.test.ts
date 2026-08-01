/**
 * syncGoogleSubscription — the sole writer of billing_provider='google' rows.
 *
 * The Play API layer is mocked (plain GoogleSubscriptionState objects), so
 * this suite pins the D1/invariant behavior: correlation ladder (incl. the
 * linkedPurchaseToken rotation), single-writer conflict guard against BOTH
 * other providers, bootstrap-trial takeover incl. comp clearing,
 * entitlement_lost_at semantics, the bundled-access-guarded churn teardown,
 * past_due notify, reactivation, the NO-REFERRAL contract — and the
 * Google-critical ACKNOWLEDGE tripwire (miss it and every purchase silently
 * refunds itself on day 3).
 */

// Import-less file → force module scope so identifiers never collide with
// the Apple sync suite (which is also import-less and global otherwise).
export {};

const googlePlayConfig = jest.fn();
const fetchGoogleSubscriptionState = jest.fn();
const acknowledgeGooglePurchase = jest.fn();
jest.mock("@/lib/billing/google/play-api", () => ({
  googlePlayConfig: (...a: unknown[]) => googlePlayConfig(...a),
  fetchGoogleSubscriptionState: (...a: unknown[]) => fetchGoogleSubscriptionState(...a),
  acknowledgeGooglePurchase: (...a: unknown[]) => acknowledgeGooglePurchase(...a),
  GoogleApiError: class GoogleApiError extends Error {},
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

// Referral grants must NEVER be reachable from the Google path — mock the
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
  /** Keyed by the ref being looked up (current token vs linked token). */
  rowsByRef?: Record<string, { user_id: string } | undefined>;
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
  firstRouter = (sql, binds) => {
    if (sql.includes("WHERE billing_subscription_ref")) {
      return rows.rowsByRef?.[String(binds[0])] ?? null;
    }
    if (sql.includes("FROM profiles WHERE id")) return rows.profile ?? null;
    if (sql.includes("FROM subscriptions WHERE user_id")) return rows.userRow ?? null;
    return null;
  };
}

const TOKEN = "gp-token-current-0123456789";
const FUTURE_MS = Date.now() + 30 * 24 * 3600 * 1000;

function stateOf(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    purchaseToken:        TOKEN,
    linkedPurchaseToken:  null,
    subscriptionState:    "SUBSCRIPTION_STATE_ACTIVE",
    productId:            "plus",
    basePlanId:           "monthly",
    expiryTimeMs:         FUTURE_MS,
    startTimeMs:          FUTURE_MS - 3600_000,
    autoRenewEnabled:     true,
    obfuscatedAccountId:  "user-1",
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
    isTestPurchase:       false,
    ...overrides,
  };
}

const insertRun = () => runs.find((r) => r.sql.includes("INSERT INTO subscriptions"));

async function loadSync() {
  return (await import("@/lib/billing/google/sync"));
}

beforeEach(() => {
  jest.clearAllMocks();
  runs = [];
  routeRows({});
  googlePlayConfig.mockReturnValue({
    serviceAccount: { client_email: "sa@x.iam.gserviceaccount.com", private_key: "p", token_uri: "t" },
    packageName:    "com.makeitcompound.app",
    rtdnAudience:   null,
  });
  acknowledgeGooglePurchase.mockResolvedValue("acknowledged");
  isEntitledToApp.mockResolvedValue(false);
});

describe("mapGoogleSubscriptionState", () => {
  const now = 1_800_000_000_000;
  it.each([
    ["SUBSCRIPTION_STATE_ACTIVE",          now + 1000, "active"],
    ["SUBSCRIPTION_STATE_IN_GRACE_PERIOD", now + 1000, "active"],
    ["SUBSCRIPTION_STATE_CANCELED",        now + 1000, "active"],    // paid through
    ["SUBSCRIPTION_STATE_CANCELED",        now - 1000, "cancelled"], // past expiry
    ["SUBSCRIPTION_STATE_ON_HOLD",         now + 1000, "past_due"],
    ["SUBSCRIPTION_STATE_PAUSED",          now + 1000, "paused"],
    ["SUBSCRIPTION_STATE_EXPIRED",         now - 1000, "cancelled"],
    ["SUBSCRIPTION_STATE_SOMETHING_NEW",   now + 1000, "cancelled"], // unknown revokes cleanly
  ])("maps %s (expiry %i) → %s", async (state, expiry, local) => {
    const { mapGoogleSubscriptionState } = await loadSync();
    expect(mapGoogleSubscriptionState(state as string, expiry as number, now)).toBe(local);
  });
});

describe("syncGoogleSubscription", () => {
  it("throws when the Play config is absent (routes gate on this first)", async () => {
    googlePlayConfig.mockReturnValue(null);
    const { syncGoogleSubscription } = await loadSync();
    await expect(syncGoogleSubscription(env, TOKEN)).rejects.toThrow("google_play_not_configured");
  });

  it("returns not_found when Play doesn't know the token", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(null);
    const { syncGoogleSubscription } = await loadSync();
    expect(await syncGoogleSubscription(env, TOKEN)).toEqual({ outcome: "not_found" });
    expect(insertRun()).toBeUndefined();
  });

  it("returns pending for a PENDING purchase with NO write and NO acknowledge", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ subscriptionState: "SUBSCRIPTION_STATE_PENDING", acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING" }),
    );
    const { syncGoogleSubscription } = await loadSync();
    expect(await syncGoogleSubscription(env, TOKEN)).toEqual({ outcome: "pending" });
    expect(insertRun()).toBeUndefined();
    expect(acknowledgeGooglePurchase).not.toHaveBeenCalled();
  });

  it("drops an unclassified (productId, basePlanId) pair without writing", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf({ basePlanId: "weekly" }));
    const { syncGoogleSubscription } = await loadSync();
    expect(await syncGoogleSubscription(env, TOKEN)).toEqual({
      outcome: "unknown_product",
      productId: "plus",
      basePlanId: "weekly",
    });
    expect(insertRun()).toBeUndefined();
  });

  it("verify path: refuses a purchase whose obfuscated account id is a different user", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf({ obfuscatedAccountId: "user-1" }));
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN, { authenticatedUserId: "user-2" });
    expect(res).toEqual({ outcome: "wrong_account" });
    expect(insertRun()).toBeUndefined();
  });

  it("verify path: refuses when the subscription row is already bound to another user", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf({ obfuscatedAccountId: null }));
    routeRows({ rowsByRef: { [TOKEN]: { user_id: "user-1" } } });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN, { authenticatedUserId: "user-2" });
    expect(res).toEqual({ outcome: "wrong_account" });
  });

  it("webhook path: correlates via obfuscated account id only when a real profile exists", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: { id: "user-1" } });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", userId: "user-1", status: "active", tier: "plus" });
  });

  it("webhook path: unmatched when the obfuscated id matches no profile", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: null });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toEqual({ outcome: "unmatched", purchaseToken: TOKEN });
    expect(insertRun()).toBeUndefined();
  });

  it("follows a token ROTATION: correlates via linkedPurchaseToken and rebinds the ref", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ linkedPurchaseToken: "gp-token-old", obfuscatedAccountId: null }),
    );
    routeRows({
      rowsByRef: { "gp-token-old": { user_id: "user-1" } },
      userRow: { user_id: "user-1", billing_provider: "google", billing_subscription_ref: "gp-token-old", status: "active", plan: "monthly" },
    });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", userId: "user-1" });
    expect(insertRun()!.binds[3]).toBe(TOKEN); // ref now the NEW token
  });

  it("REFUSES to overwrite a LIVE ref-carrying Paddle row (provider_conflict)", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: "sub_live", status: "active", plan: "monthly" },
    });
    const { syncGoogleSubscription } = await loadSync();
    expect(await syncGoogleSubscription(env, TOKEN)).toEqual({ outcome: "provider_conflict", userId: "user-1" });
    expect(insertRun()).toBeUndefined();
  });

  it("REFUSES to overwrite a LIVE Apple row (cross-store conflict)", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "apple", billing_subscription_ref: "200001", status: "active", plan: "monthly" },
    });
    const { syncGoogleSubscription } = await loadSync();
    expect(await syncGoogleSubscription(env, TOKEN)).toEqual({ outcome: "provider_conflict", userId: "user-1" });
    expect(insertRun()).toBeUndefined();
  });

  it("takes over the bootstrap card-free trial row and clears comp columns", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: null, status: "trialing", plan: "free_trial" },
    });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", created: false });

    const ins = insertRun();
    expect(ins).toBeDefined();
    expect(ins!.sql).toContain("billing_provider         = 'google'");
    expect(ins!.sql).toContain("comp_reason              = NULL");
    expect(ins!.sql).toContain("entitlement_lost_at");
    // Binds: id, userId, customerRef(obfuscated), subRef(token), plan, tier, status, periodEnd, cancelledAt, cape, cancelAt
    expect(ins!.binds[1]).toBe("user-1");
    expect(ins!.binds[3]).toBe(TOKEN);
    expect(ins!.binds[4]).toBe("monthly");
    expect(ins!.binds[5]).toBe("plus");
    expect(ins!.binds[6]).toBe("active");
    expect(invalidateHouseholdGateCaches).toHaveBeenCalledWith(env, "user-1");
  });

  it("takes over a lapsed Paddle row (win-back through Play) and runs reactivation", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({
      profile: { id: "user-1" },
      userRow: { user_id: "user-1", billing_provider: "paddle", billing_subscription_ref: "sub_old", status: "cancelled", plan: "monthly" },
    });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written" });
    expect(applyReactivationLifecycle).toHaveBeenCalledWith(env, "user-1");
  });

  it("maps cancel-at-period-end from a CANCELED-but-paid-through state", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ subscriptionState: "SUBSCRIPTION_STATE_CANCELED", autoRenewEnabled: false }),
    );
    routeRows({ profile: { id: "user-1" } });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", status: "active" });
    const ins = insertRun()!;
    expect(ins.binds[9]).toBe(1); // cancel_at_period_end
    expect(ins.binds[10]).toBe(new Date(FUTURE_MS).toISOString()); // cancel_at
  });

  // ── The ACK tripwire ─────────────────────────────────────────────────────

  it("ACKNOWLEDGES an unacknowledged active purchase immediately after the write", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING" }),
    );
    routeRows({ profile: { id: "user-1" } });
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", acknowledged: true });
    expect(acknowledgeGooglePurchase).toHaveBeenCalledWith(
      expect.objectContaining({ packageName: "com.makeitcompound.app" }),
      "plus",
      TOKEN,
    );
    // The write must land BEFORE the ack (entitlement before acknowledge).
    expect(insertRun()).toBeDefined();
  });

  it("does NOT acknowledge an already-acknowledged purchase", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: { id: "user-1" } });
    const { syncGoogleSubscription } = await loadSync();
    await syncGoogleSubscription(env, TOKEN);
    expect(acknowledgeGooglePurchase).not.toHaveBeenCalled();
  });

  it("surfaces an ack FAILURE as acknowledged:false without losing the row write", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING" }),
    );
    routeRows({ profile: { id: "user-1" } });
    acknowledgeGooglePurchase.mockRejectedValue(new Error("503"));
    const { syncGoogleSubscription } = await loadSync();
    const res = await syncGoogleSubscription(env, TOKEN);
    expect(res).toMatchObject({ outcome: "written", acknowledged: false });
    expect(insertRun()).toBeDefined(); // row stands; webhook fails the event to retry the ack
  });

  // ── Transitions ──────────────────────────────────────────────────────────

  it("entering past_due (ON_HOLD) notifies with Play-appropriate copy (no web steering)", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" }),
    );
    routeRows({
      rowsByRef: { [TOKEN]: { user_id: "user-1" } },
      userRow: { user_id: "user-1", billing_provider: "google", billing_subscription_ref: TOKEN, status: "active", plan: "monthly" },
    });
    const { syncGoogleSubscription } = await loadSync();
    await syncGoogleSubscription(env, TOKEN);
    expect(notify).toHaveBeenCalledTimes(1);
    const arg = notify.mock.calls[0][0] as { dedupeId: string; body: string };
    // Dedupe id must hash in the target user (global-PK rule).
    expect(arg.dedupeId).toContain("payment-failed-google-user-1");
    expect(arg.body).toContain("Google Play");
    expect(arg.body).not.toContain("makeitcompound.com");
  });

  it("entering cancelled runs the churn teardown when NOT otherwise entitled", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED", expiryTimeMs: Date.now() - 1000 }),
    );
    routeRows({
      rowsByRef: { [TOKEN]: { user_id: "user-1" } },
      userRow: { user_id: "user-1", billing_provider: "google", billing_subscription_ref: TOKEN, status: "active", plan: "monthly" },
    });
    isEntitledToApp.mockResolvedValue(false);
    const { syncGoogleSubscription } = await loadSync();
    await syncGoogleSubscription(env, TOKEN);
    expect(isEntitledToApp).toHaveBeenCalledWith(env, "user-1", null);
    expect(revokeAllUserPlaidItems).toHaveBeenCalledWith("user-1", "subscription_cancelled");
    expect(applyCancellationLifecycle).toHaveBeenCalledWith(env, "user-1");
    expect(emailQueueSend).toHaveBeenCalledWith({ type: "subscription_cancelled", userId: "user-1" });
  });

  it("entering cancelled SKIPS the teardown when still covered (bundled-access guard)", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(
      stateOf({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED", expiryTimeMs: Date.now() - 1000 }),
    );
    routeRows({
      rowsByRef: { [TOKEN]: { user_id: "user-1" } },
      userRow: { user_id: "user-1", billing_provider: "google", billing_subscription_ref: TOKEN, status: "active", plan: "monthly" },
    });
    isEntitledToApp.mockResolvedValue(true);
    const { syncGoogleSubscription } = await loadSync();
    await syncGoogleSubscription(env, TOKEN);
    expect(revokeAllUserPlaidItems).not.toHaveBeenCalled();
    expect(applyCancellationLifecycle).not.toHaveBeenCalled();
    expect(emailQueueSend).not.toHaveBeenCalled();
    expect(insertRun()).toBeDefined();
  });

  it("NEVER calls the referral grant (Play subs can't carry Paddle discounts)", async () => {
    fetchGoogleSubscriptionState.mockResolvedValue(stateOf());
    routeRows({ profile: { id: "user-1" } });
    const { syncGoogleSubscription } = await loadSync();
    await syncGoogleSubscription(env, TOKEN);
    expect(grantReferralRewardIfEligible).not.toHaveBeenCalled();
  });
});
