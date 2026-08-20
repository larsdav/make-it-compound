/**
 * Status-ladder + method_data parsing tests for lib/budget-methods/setup.ts.
 * The status ladder is the contract the coach roster badge and the detail
 * panel both render — see specs/budget-methods.md.
 */

import {
  computeBudgetSetupStatus,
  parseFiftyThirtyTwentyMethodData,
  parseMethodData,
  parseZeroBasedMethodData,
  type BudgetSetupRow,
} from "@/lib/budget-methods/setup";

const DAY_MS = 86_400_000;

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function setupRow(overrides: Partial<BudgetSetupRow> = {}): BudgetSetupRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    userId: "00000000-0000-0000-0000-000000000002",
    budgetMethod: "plan_ahead",
    setupVersion: 1,
    monthlyIncomeCents: 500_000,
    incomeSource: "setup",
    methodData: { daytoday_budget_cents: 100_000, fixed_total_cents: 200_000, sinking_total_cents: 50_000 },
    zeroBasedData: { category_count: 0, income_assigned_cents: 0 },
    fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
    customData: { template_id: null, bucket_count: 0 },
    payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 , savings_target_basis: "take_home" as const},
    envelopeData: { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 },
    completedAt: isoDaysAgo(10),
    createdAt: isoDaysAgo(12),
    updatedAt: isoDaysAgo(10),
    ...overrides,
  };
}

const healthyInputs = {
  daytodayActualCents:   50_000,
  sinkingFundUpdatedAts: [isoDaysAgo(5)],
  lastTransactionAt:     isoDaysAgo(1),
};

describe("computeBudgetSetupStatus", () => {
  it("returns not_started when there is no budget_setup row", () => {
    expect(computeBudgetSetupStatus({ setup: null, ...healthyInputs })).toBe("not_started");
  });

  it("returns in_progress when the row exists but completed_at is null", () => {
    expect(
      computeBudgetSetupStatus({ setup: setupRow({ completedAt: null }), ...healthyInputs }),
    ).toBe("in_progress");
  });

  it("returns on_track for a healthy completed Plan Ahead setup", () => {
    expect(computeBudgetSetupStatus({ setup: setupRow(), ...healthyInputs })).toBe("on_track");
  });

  it("returns over_budget when day-to-day actual exceeds the target by more than 5%", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        ...healthyInputs,
        daytodayActualCents: 106_000, // > 100_000 × 1.05
      }),
    ).toBe("over_budget");
  });

  it("stays on_track at exactly the 5% tolerance boundary", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        ...healthyInputs,
        daytodayActualCents: 105_000,
      }),
    ).toBe("on_track");
  });

  it("over_budget wins over needs_attention", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        daytodayActualCents:   200_000,
        sinkingFundUpdatedAts: [isoDaysAgo(45)],
        lastTransactionAt:     isoDaysAgo(20),
      }),
    ).toBe("over_budget");
  });

  it("returns needs_attention when a sinking fund has been untouched 30+ days", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        ...healthyInputs,
        sinkingFundUpdatedAts: [isoDaysAgo(5), isoDaysAgo(31)],
      }),
    ).toBe("needs_attention");
  });

  it("returns needs_attention when there are no transactions for 14+ days", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        ...healthyInputs,
        lastTransactionAt: isoDaysAgo(15),
      }),
    ).toBe("needs_attention");
  });

  it("returns needs_attention when the client has no transactions at all", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow(),
        ...healthyInputs,
        lastTransactionAt: null,
      }),
    ).toBe("needs_attention");
  });

  it("returns over_budget for an envelope client with an over-spent envelope", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({
          budgetMethod: "envelope",
          envelopeData: { envelope_count: 3, funded_total_cents: 90_000, unfunded_income_cents: 410_000 },
        }),
        ...healthyInputs,
        envelopesOverBudget: 1,
      }),
    ).toBe("over_budget");
  });

  it("stays on_track for an envelope client with no over-spent envelopes", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({
          budgetMethod: "envelope",
          envelopeData: { envelope_count: 3, funded_total_cents: 90_000, unfunded_income_cents: 410_000 },
        }),
        ...healthyInputs,
        envelopesOverBudget: 0,
      }),
    ).toBe("on_track");
  });

  it("ignores the day-to-day check when the target is zero (unset)", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ methodData: { daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 } }),
        ...healthyInputs,
        daytodayActualCents: 999_999,
      }),
    ).toBe("on_track");
  });

  it("returns over_budget for a zero-based client with any category over budget", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "zero_based", zeroBasedData: { category_count: 12, income_assigned_cents: 500_000 } }),
        ...healthyInputs,
        zeroBasedCategoriesOverBudget: 1,
      }),
    ).toBe("over_budget");
  });

  it("zero-based stays on_track with no categories over budget", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "zero_based", zeroBasedData: { category_count: 12, income_assigned_cents: 500_000 } }),
        ...healthyInputs,
        zeroBasedCategoriesOverBudget: 0,
      }),
    ).toBe("on_track");
  });

  it("the Plan Ahead day-to-day check never fires for a zero-based client", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "zero_based" }),
        ...healthyInputs,
        daytodayActualCents: 999_999,
      }),
    ).toBe("on_track");
  });

  // ── 50/30/20 (income 500_000: needs target 250_000, wants 150_000, savings 100_000) ──

  it("returns over_budget for a 50/30/20 client with a bucket > target × 1.05", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "fifty_thirty_twenty" }),
        ...healthyInputs,
        fiftyThirtyTwentySpendByBucket: { needs: 100_000, wants: 158_000, savings: 0 }, // wants > 150_000 × 1.05
      }),
    ).toBe("over_budget");
  });

  it("50/30/20 stays on_track at exactly the 5% tolerance boundary", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "fifty_thirty_twenty" }),
        ...healthyInputs,
        fiftyThirtyTwentySpendByBucket: { needs: 262_500, wants: 150_000, savings: 0 }, // needs == 250_000 × 1.05
      }),
    ).toBe("on_track");
  });

  it("the 50/30/20 check never fires without income (targets underivable)", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "fifty_thirty_twenty", monthlyIncomeCents: null }),
        ...healthyInputs,
        fiftyThirtyTwentySpendByBucket: { needs: 999_999, wants: 999_999, savings: 999_999 },
      }),
    ).toBe("on_track");
  });

  it("the Plan Ahead day-to-day check never fires for a 50/30/20 client", () => {
    expect(
      computeBudgetSetupStatus({
        setup: setupRow({ budgetMethod: "fifty_thirty_twenty" }),
        ...healthyInputs,
        daytodayActualCents: 999_999,
      }),
    ).toBe("on_track");
  });
});

describe("parseMethodData", () => {
  it("parses a full Plan Ahead payload", () => {
    expect(
      parseMethodData(JSON.stringify({ daytoday_budget_cents: 1, fixed_total_cents: 2, sinking_total_cents: 3 })),
    ).toEqual({ daytoday_budget_cents: 1, fixed_total_cents: 2, sinking_total_cents: 3 });
  });

  it("defaults missing fields to zero (partially-completed setup)", () => {
    expect(parseMethodData(JSON.stringify({ fixed_total_cents: 42 }))).toEqual({
      daytoday_budget_cents: 0,
      fixed_total_cents: 42,
      sinking_total_cents: 0,
    });
  });

  it("reads corrupt JSON and null as zeros instead of throwing", () => {
    expect(parseMethodData("{not json")).toEqual({ daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 });
    expect(parseMethodData(null)).toEqual({ daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 });
  });
});

describe("parseZeroBasedMethodData", () => {
  it("parses a full zero-based payload", () => {
    expect(
      parseZeroBasedMethodData(JSON.stringify({ category_count: 12, income_assigned_cents: 500_000 })),
    ).toEqual({ category_count: 12, income_assigned_cents: 500_000 });
  });

  it("defaults missing fields and tolerates corrupt JSON", () => {
    expect(parseZeroBasedMethodData(JSON.stringify({ category_count: 3 }))).toEqual({
      category_count: 3,
      income_assigned_cents: 0,
    });
    expect(parseZeroBasedMethodData("{not json")).toEqual({ category_count: 0, income_assigned_cents: 0 });
    expect(parseZeroBasedMethodData(null)).toEqual({ category_count: 0, income_assigned_cents: 0 });
  });

  it("ignores the other method's keys (raw-merge upsert keeps blobs separate)", () => {
    expect(
      parseZeroBasedMethodData(JSON.stringify({ daytoday_budget_cents: 7, category_count: 2, income_assigned_cents: 9 })),
    ).toEqual({ category_count: 2, income_assigned_cents: 9 });
  });
});

describe("parseFiftyThirtyTwentyMethodData", () => {
  it("parses a stored percentage payload", () => {
    expect(
      parseFiftyThirtyTwentyMethodData(JSON.stringify({ needs_target_pct: 60, wants_target_pct: 20, savings_target_pct: 20 })),
    ).toEqual({ needs_target_pct: 60, wants_target_pct: 20, savings_target_pct: 20 });
  });

  it("defaults missing fields to the classic 50/30/20 and tolerates corrupt JSON", () => {
    expect(parseFiftyThirtyTwentyMethodData(JSON.stringify({ needs_target_pct: 70 }))).toEqual({
      needs_target_pct: 70,
      wants_target_pct: 30,
      savings_target_pct: 20,
    });
    expect(parseFiftyThirtyTwentyMethodData("{not json")).toEqual({
      needs_target_pct: 50,
      wants_target_pct: 30,
      savings_target_pct: 20,
    });
    expect(parseFiftyThirtyTwentyMethodData(null)).toEqual({
      needs_target_pct: 50,
      wants_target_pct: 30,
      savings_target_pct: 20,
    });
  });

  it("rejects float percentages (integers-only rule) via the default fallback", () => {
    expect(parseFiftyThirtyTwentyMethodData(JSON.stringify({ needs_target_pct: 50.5 }))).toEqual({
      needs_target_pct: 50,
      wants_target_pct: 30,
      savings_target_pct: 20,
    });
  });
});
