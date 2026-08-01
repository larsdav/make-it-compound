/**
 * Tests for the Plus-gating-aware cost-alerts additions (cost audit follow-up):
 *
 *   - checkHouseholdMargin is now TIER-AWARE: Recurring/Investments only bill
 *     at Plaid for a Plus-tier household, so the margin check must resolve
 *     each household's tier (from the OWNER's subscription) and compare
 *     against that tier's own net revenue, falling back to Base pricing when
 *     the tier can't be resolved.
 *   - checkAiUsage is a brand-new tripwire on lib/ai/budget.ts's daily-call
 *     counter (mirrors its key format + default cap, without importing from
 *     that module).
 *   - detectPlaidProductRatchet is a brand-new detect-only sweep for non-Plus
 *     users who still have Plaid-sourced investment holdings or recurring-
 *     stream rows after a Plus→Base downgrade (Plaid keeps billing the
 *     product at the Item level until it's detached).
 *
 * All three read/write through a mocked CostAlertEnv (see __mocks__/cfEnvMock),
 * exactly like the existing detectOrphanedPlaidItems tests in
 * crons-fixes.test.ts.
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */

jest.mock("@/lib/analytics/metric", () => ({
  writeMetric: jest.fn(),
}));

jest.mock("@/src/workers/cron/alert-email", () => ({
  sendAdminAlert: jest.fn().mockResolvedValue(undefined),
}));

import {
  checkHouseholdMargin,
  checkAiUsage,
  checkCloudflareEmail,
  detectPlaidProductRatchet,
  sendAlertEmail,
} from "@/src/workers/cron/cost-alerts";
import { sendAdminAlert } from "@/src/workers/cron/alert-email";
import {
  isGrantingPlusTier,
  resolveNetRevenueBase,
  costEnvFromProcessEnv,
} from "@/lib/plaid/cost-model";

beforeEach(() => {
  jest.clearAllMocks();
});

// ── checkHouseholdMargin — tier-aware ────────────────────────────────────────

describe("checkHouseholdMargin — tier-aware margin check", () => {
  it("flags a BASE household once its base-rate cost reaches Base net revenue ($8.99)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          household_id: "h-base", owner_status: "active", owner_plan_tier: "base",
          invest_accounts: 0, other_accounts: 30, // 30 * 0.30 = $9.00 >= $8.99
        },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await checkHouseholdMargin(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].metric).toBe("household_margin_negative");
    expect(alerts[0].body).toContain("h-base");
    expect(alerts[0].body).toContain("base tier");
  });

  it("does NOT flag a PLUS household with the same account count (higher net revenue + the Recurring adder correctly attributed)", async () => {
    const env = createMockEnv();
    env.PLAID_RECURRING_ENABLED = "true";
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          household_id: "h-plus", owner_status: "active", owner_plan_tier: "plus",
          // 30 * (0.30 base + 0.15 recurring) = 30 * 0.45 = $13.50, well under $15.64
          invest_accounts: 0, other_accounts: 30,
        },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await checkHouseholdMargin(env as any, alerts);

    expect(alerts).toHaveLength(0);
  });

  it("falls back to BASE pricing when the household's owner has no subscriptions row (conservative — trips earlier, never later)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          household_id: "h-unresolved", owner_status: null, owner_plan_tier: null,
          invest_accounts: 0, other_accounts: 30, // Base rate: 30 * 0.30 = $9.00 >= $8.99
        },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await checkHouseholdMargin(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain("base tier");
  });

  it("a cancelled owner subscription does not grant Plus, even with plan_tier='plus' on the row", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          household_id: "h-cancelled", owner_status: "cancelled", owner_plan_tier: "plus",
          invest_accounts: 0, other_accounts: 30,
        },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await checkHouseholdMargin(env as any, alerts);

    // Falls back to Base rates/revenue → still flagged (cancelled != active/trialing).
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain("base tier");
  });
});

// checkHouseholdMargin's candidate query lost its unordered LIMIT 500 (perf
// audit 2026-07-10, cost-alerts.ts fix #5): truncation past that many
// households now drops the CHEAPEST ones (ORDER BY account count DESC),
// never an arbitrary DB-order slice, and logs a warning at exactly the limit
// so a truncation is never silent.
describe("checkHouseholdMargin — scan-limit ordering + truncation warning", () => {
  it("orders the candidate query by account count DESC before the LIMIT", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { household_id: "h1", owner_status: "active", owner_plan_tier: "base", invest_accounts: 0, other_accounts: 1 },
      ],
      meta: {}, success: true,
    });

    await checkHouseholdMargin(env as any, []);

    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls[0]?.[0] as string;
    expect(sql).toMatch(/ORDER BY COUNT\(\*\) DESC/);
    expect(sql).toMatch(/LIMIT \?/);
    // Bound scan limit (HOUSEHOLD_MARGIN_SCAN_LIMIT in cost-alerts.ts, not exported).
    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith(500);
  });

  it("warns when exactly the scan limit (500) rows come back — possible truncation", async () => {
    const env = createMockEnv();
    const rows = Array.from({ length: 500 }, (_, i) => ({
      household_id: `h-${i}`, owner_status: "active", owner_plan_tier: "base",
      invest_accounts: 0, other_accounts: 1, // cheap — won't itself trip the margin alert
    }));
    env.DB_CORE._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await checkHouseholdMargin(env as any, []);
      const warned = warnSpy.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].includes("household_margin_candidates_truncated"),
      );
      expect(warned).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("does not warn when rows come back under the scan limit", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { household_id: "h1", owner_status: "active", owner_plan_tier: "base", invest_accounts: 0, other_accounts: 1 },
      ],
      meta: {}, success: true,
    });

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await checkHouseholdMargin(env as any, []);
      const warned = warnSpy.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].includes("household_margin_candidates_truncated"),
      );
      expect(warned).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// ── checkAiUsage ──────────────────────────────────────────────────────────────

describe("checkAiUsage — Workers AI daily-call-cap tripwire", () => {
  function mockAiCounters(env: ReturnType<typeof createMockEnv>, todayCount: string | null, yesterdayCount: string | null) {
    const today     = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    (env.KV_CACHE.get as jest.Mock).mockImplementation((key: string) => {
      if (key === `ai:calls:${today}`) return Promise.resolve(todayCount);
      if (key === `ai:calls:${yesterday}`) return Promise.resolve(yesterdayCount);
      return Promise.resolve(null);
    });
  }

  it("fires an alert at/above 80% of the default 10,000/day cap", async () => {
    const env = createMockEnv();
    mockAiCounters(env, "8500", "0");

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].metric).toBe("ai_usage_pct");
    expect(alerts[0].observed).toBeCloseTo(0.85);
  });

  it("does not fire below 80%", async () => {
    const env = createMockEnv();
    mockAiCounters(env, "1000", "500");

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(0);
  });

  it("uses yesterday's count when it's the higher of the two", async () => {
    const env = createMockEnv();
    mockAiCounters(env, "100", "9000"); // yesterday's spike still trips the alarm today

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(1);
  });

  it("honors an AI_DAILY_CALL_CAP override", async () => {
    const env = createMockEnv();
    (env as any).AI_DAILY_CALL_CAP = "100";
    mockAiCounters(env, "85", "0"); // 85% of the overridden 100 cap — would be 0.85% of the 10k default

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(1);
  });

  it("treats missing counters as zero (no KV data yet)", async () => {
    const env = createMockEnv();
    mockAiCounters(env, null, null);

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(0);
  });

  // TRANSITION coverage (cost-alerts.ts fix #2, perf audit 2026-07-10): the
  // GLOBAL ai:calls:<date> counter's write path moved from KV to the atomic
  // ops_counters D1 table (lib/ai/budget.ts). checkAiUsage now reads BOTH
  // stores per day and takes the max, so the alert can't go quiet mid-deploy.
  it("uses the D1 (ops_counters) count when it exceeds the legacy KV count", async () => {
    const env = createMockEnv();
    // Promise.all evaluates array elements left-to-right, so each entry's
    // synchronous prelude (readOpsCounter's `.prepare().bind()`) runs in
    // declared order before any awaits resolve — D1-today is called before
    // D1-yesterday, so mockResolvedValueOnce order matches call order (same
    // pattern the detectPlaidProductRatchet tests above rely on).
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ count: 9000 }) // D1 today
      .mockResolvedValueOnce({ count: 0 });   // D1 yesterday
    mockAiCounters(env, "100", "0"); // legacy KV today/yesterday — much lower

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    // D1's 9000 wins over KV's 100 for today → 90% of the 10k default cap.
    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBeCloseTo(0.9);
  });

  it("falls back to the legacy KV count when D1 has no row yet (mid-transition)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValue(null); // no ops_counters rows yet
    mockAiCounters(env, "8500", "0");

    const alerts: any[] = [];
    await checkAiUsage(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBeCloseTo(0.85);
  });

  it("reads the D1 counter keyed on the same date strings as the KV keys", async () => {
    const env = createMockEnv();
    mockAiCounters(env, "0", "0");

    await checkAiUsage(env as any, []);

    const today     = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const boundKeys = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.map((c) => c[0]);
    expect(boundKeys).toEqual(expect.arrayContaining([`ai:calls:${today}`, `ai:calls:${yesterday}`]));
  });
});

// ── checkCloudflareEmail ──────────────────────────────────────────────────────
//
// The email_cf_sent / email_cf_failed counters' WRITE path is moving from KV
// to the atomic ops_counters D1 table in a concurrent change (queue-consumer.ts,
// same key strings). These tests exercise the READ side (cost-alerts.ts fix
// #3): unlike checkAiUsage's peak-style max(), these are ACCUMULATING period
// counters (monthly / daily), so the correct transition read is
// d1Value + legacyKvValue — a SUM, not a max — since the KV value freezes
// (doesn't reset to 0) at the deploy that flips the writer.

describe("checkCloudflareEmail — D1 + legacy-KV transition read (SUM)", () => {
  const month        = new Date().toISOString().slice(0, 7);
  const todayStr      = new Date().toISOString().slice(0, 10);
  const yesterdayStr  = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  /** KV_CACHE.get receives the key directly, so a simple by-key stub is
   *  enough (unlike the D1 side, which needs mockResolvedValueOnce chaining
   *  keyed on call order — see the checkAiUsage tests above). */
  function mockKvByKey(env: ReturnType<typeof createMockEnv>, values: Record<string, string | null>) {
    (env.KV_CACHE.get as jest.Mock).mockImplementation((key: string) =>
      Promise.resolve(key in values ? values[key] : null),
    );
  }

  it("sums D1 + legacy KV for the monthly sent quota", async () => {
    const env = createMockEnv();
    // Call order inside checkCloudflareEmail: D1-sent is the only D1 read in
    // the first (sent-quota) Promise.all block.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ count: 500 }); // D1 sent
    mockKvByKey(env, { [`email_cf_sent:${month}`]: "2600" });      // frozen at cutover

    const alerts: any[] = [];
    await checkCloudflareEmail(env as any, alerts);

    const usageAlert = alerts.find((a) => a.metric === "cf_email_usage_pct");
    expect(usageAlert).toBeDefined();
    // 500 (D1) + 2,600 (KV) = 3,100 sent vs the 3,000 included quota ≈ 103.3%.
    expect(usageAlert!.observed).toBeCloseTo(3100 / 3000, 3);
  });

  it("does not fire the usage tripwire on D1-only volume just under the 80% threshold (steady state, KV empty)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ count: 2399 }); // just under 80% of 3,000
    mockKvByKey(env, {}); // no legacy KV value at all

    const alerts: any[] = [];
    await checkCloudflareEmail(env as any, alerts);

    expect(alerts.some((a) => a.metric === "cf_email_usage_pct")).toBe(false);
  });

  it("sums D1 + legacy KV across both days for the failure tripwire", async () => {
    const env = createMockEnv();
    // Call order: D1-sent, D1-failed-today, D1-failed-yesterday.
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ count: 0 }) // D1 sent (irrelevant here)
      .mockResolvedValueOnce({ count: 4 }) // D1 failed today
      .mockResolvedValueOnce({ count: 3 }); // D1 failed yesterday
    mockKvByKey(env, {
      [`email_cf_failed:${todayStr}`]:     "2", // frozen at cutover
      [`email_cf_failed:${yesterdayStr}`]: "1",
    });

    const alerts: any[] = [];
    await checkCloudflareEmail(env as any, alerts);

    // (4 D1 + 2 KV) today + (3 D1 + 1 KV) yesterday = 10 — at the threshold.
    const failureAlert = alerts.find((a) => a.metric === "cf_email_failures");
    expect(failureAlert).toBeDefined();
    expect(failureAlert!.observed).toBe(10);
  });

  it("does not fire the failure tripwire when the summed count is under threshold", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 1 });
    mockKvByKey(env, {
      [`email_cf_failed:${todayStr}`]:     "1",
      [`email_cf_failed:${yesterdayStr}`]: "0",
    });

    const alerts: any[] = [];
    await checkCloudflareEmail(env as any, alerts);

    expect(alerts.some((a) => a.metric === "cf_email_failures")).toBe(false);
  });
});

// ── detectPlaidProductRatchet ────────────────────────────────────────────────

describe("detectPlaidProductRatchet — non-Plus users still billing Investments/Recurring", () => {
  it("flags a Base-tier user with Plaid-sourced holdings, skips a Plus-tier user", async () => {
    const env = createMockEnv();
    // Query order in the implementation: (1) account_holdings, (2) recurring_streams —
    // both against DB_LEDGER's shared statement mock, resolved via Promise.all,
    // so mockResolvedValueOnce order must match call order.
    env.DB_LEDGER._stmt.all
      .mockResolvedValueOnce({
        results: [
          { user_id: "base-user", n: 2 },
          { user_id: "plus-user", n: 1 },
        ],
        meta: {}, success: true,
      })
      .mockResolvedValueOnce({ results: [], meta: {}, success: true });

    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { user_id: "base-user", status: "active", plan_tier: "base", owner_status: null, owner_plan_tier: null, has_live_item: 1 },
        { user_id: "plus-user", status: "active", plan_tier: "plus", owner_status: null, owner_plan_tier: null, has_live_item: 1 },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(1);
    expect(alerts[0].body).toContain("base-user");
    expect(alerts[0].body).not.toContain("plus-user");
  });

  it("skips a member whose HOUSEHOLD OWNER is Plus-tier, even with no personal subscription", async () => {
    const env = createMockEnv();
    env.DB_LEDGER._stmt.all
      .mockResolvedValueOnce({ results: [], meta: {}, success: true }) // holdings
      .mockResolvedValueOnce({ results: [{ user_id: "member-user", n: 3 }], meta: {}, success: true }); // recurring

    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { user_id: "member-user", status: null, plan_tier: null, owner_status: "active", owner_plan_tier: "plus", has_live_item: 1 },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(0);
  });

  it("flags a non-Plus user with leftover recurring_streams rows too, combining both signals in the body", async () => {
    const env = createMockEnv();
    env.DB_LEDGER._stmt.all
      .mockResolvedValueOnce({ results: [{ user_id: "u1", n: 4 }], meta: {}, success: true }) // holdings
      .mockResolvedValueOnce({ results: [{ user_id: "u1", n: 2 }], meta: {}, success: true }); // recurring

    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [{ user_id: "u1", status: "cancelled", plan_tier: "plus", owner_status: null, owner_plan_tier: null, has_live_item: 1 }],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(1);
    expect(alerts[0].body).toContain("4 Plaid-synced holding row(s)");
    expect(alerts[0].body).toContain("2 recurring stream(s)");
  });

  it("skips a Base-tier user whose plaid_items are ALL disconnected — residual rows, not billing", async () => {
    const env = createMockEnv();
    env.DB_LEDGER._stmt.all
      .mockResolvedValueOnce({ results: [], meta: {}, success: true }) // holdings
      .mockResolvedValueOnce({
        results: [
          { user_id: "residue-user", n: 16 },
          { user_id: "live-user",    n: 3 },
        ],
        meta: {}, success: true,
      }); // recurring

    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        // Cancelled Plus trial, every Item revoked via /item/remove → residue only.
        { user_id: "residue-user", status: "cancelled", plan_tier: "plus", owner_status: null, owner_plan_tier: null, has_live_item: 0 },
        // Same tier state but still holds a live Item → genuinely at risk of billing.
        { user_id: "live-user",    status: "cancelled", plan_tier: "plus", owner_status: null, owner_plan_tier: null, has_live_item: 1 },
      ],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(1);
    expect(alerts[0].body).toContain("live-user");
    expect(alerts[0].body).not.toContain("residue-user");
  });

  it("no-ops (and never queries DB_CORE) when neither table has any rows", async () => {
    const env = createMockEnv();
    env.DB_LEDGER._stmt.all
      .mockResolvedValueOnce({ results: [], meta: {}, success: true })
      .mockResolvedValueOnce({ results: [], meta: {}, success: true });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(0);
    expect(env.DB_CORE._stmt.all).not.toHaveBeenCalled();
  });
});

// ── sendAlertEmail — non-prod suppression (2026-08-01) ───────────────────────
// Dev cost numbers are sandbox noise, not spend, so the deployed dev worker
// must not email them. Standard outbound-guard semantics: ENVIRONMENT set and
// ≠ production suppresses; prod always sends; jest/local (unset) unaffected.

describe("sendAlertEmail — non-prod suppression", () => {
  const alert = { metric: "m", threshold: 1, observed: 2, subject: "s", body: "<p>b</p>" };

  it("suppresses the email on a deployed non-prod worker (ENVIRONMENT=development)", async () => {
    const env = createMockEnv();
    (env as any).ENVIRONMENT = "development";
    await sendAlertEmail(env as any, alert as any);
    expect(sendAdminAlert).not.toHaveBeenCalled();
  });

  it("sends on prod (ENVIRONMENT=production)", async () => {
    const env = createMockEnv();
    (env as any).ENVIRONMENT = "production";
    await sendAlertEmail(env as any, alert as any);
    expect(sendAdminAlert).toHaveBeenCalledTimes(1);
  });
});

// ── lib/plaid/cost-model.ts — resolvers exercised directly ──────────────────

describe("isGrantingPlusTier", () => {
  it("grants Plus only for active/trialing status AND plan_tier='plus'", () => {
    expect(isGrantingPlusTier({ status: "active", plan_tier: "plus" })).toBe(true);
    expect(isGrantingPlusTier({ status: "trialing", plan_tier: "plus" })).toBe(true);
    expect(isGrantingPlusTier({ status: "active", plan_tier: "base" })).toBe(false);
    expect(isGrantingPlusTier({ status: "cancelled", plan_tier: "plus" })).toBe(false);
    expect(isGrantingPlusTier({ status: "past_due", plan_tier: "plus" })).toBe(false);
    expect(isGrantingPlusTier({ status: null, plan_tier: null })).toBe(false);
  });
});

describe("resolveNetRevenueBase", () => {
  it("defaults to 8.99 (2026-06-24 repricing: 9.99 × 0.95 − 0.50)", () => {
    expect(resolveNetRevenueBase({})).toBeCloseTo(8.99);
  });

  it("honors the NET_REVENUE_PER_SUB_USD override", () => {
    expect(resolveNetRevenueBase({ NET_REVENUE_PER_SUB_USD: "12.34" })).toBeCloseTo(12.34);
  });

  it("rejects an explicit zero override (nonsensical for net revenue) and falls back to the default", () => {
    expect(resolveNetRevenueBase({ NET_REVENUE_PER_SUB_USD: "0" })).toBeCloseTo(8.99);
  });
});

describe("costEnvFromProcessEnv", () => {
  it("plucks only the known Plaid-cost-model fields from process.env", () => {
    const fakeProcessEnv = {
      PLAID_COST_PER_ACCOUNT: "0.99",
      SOME_UNRELATED_VAR: "x",
    } as unknown as NodeJS.ProcessEnv;

    expect(costEnvFromProcessEnv(fakeProcessEnv)).toEqual({
      PLAID_COST_PER_ACCOUNT: "0.99",
      PLAID_COST_PER_ITEM: undefined,
      PLAID_COST_REFRESH_PER_CALL: undefined,
      PLAID_RECURRING_ENABLED: undefined,
      PLAID_INVESTMENTS_ENABLED: undefined,
      NET_REVENUE_PER_SUB_USD: undefined,
    });
  });
});
