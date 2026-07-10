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

import {
  checkHouseholdMargin,
  checkAiUsage,
  detectPlaidProductRatchet,
} from "@/src/workers/cron/cost-alerts";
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
        { user_id: "base-user", status: "active", plan_tier: "base", owner_status: null, owner_plan_tier: null },
        { user_id: "plus-user", status: "active", plan_tier: "plus", owner_status: null, owner_plan_tier: null },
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
        { user_id: "member-user", status: null, plan_tier: null, owner_status: "active", owner_plan_tier: "plus" },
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
      results: [{ user_id: "u1", status: "cancelled", plan_tier: "plus", owner_status: null, owner_plan_tier: null }],
      meta: {}, success: true,
    });

    const alerts: any[] = [];
    await detectPlaidProductRatchet(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(1);
    expect(alerts[0].body).toContain("4 Plaid-synced holding row(s)");
    expect(alerts[0].body).toContain("2 recurring stream(s)");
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
