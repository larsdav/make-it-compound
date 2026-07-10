/**
 * Tests for the archive-stall detector in src/workers/cron/cost-alerts.ts.
 *
 * evaluateArchiveHealth is the pure core of checkArchiveStall: it turns the
 * `metrics:archiveHealth` KV record (written nightly by archiveOldTransactions
 * in daily.ts) into an ok / stalled / stale verdict. The thresholds it pins:
 *   • stalled at 2+ consecutive zero-progress nights with a backlog
 *   • stale at 48h+ since the record was last written
 *   • a missing record is OK (heartbeat check owns "cron not running")
 */

import {
  evaluateArchiveHealth,
  evaluateReaperHealth,
  resolvePlaidCostRates,
  estimateHouseholdPlaidCost,
  isHouseholdMarginNegative,
  householdDuplicateItemsToFlag,
  type ArchiveHealth,
  type ReaperHealth,
  type DuplicateScanRow,
} from "@/src/workers/cron/cost-alerts";

const NOW = new Date("2026-06-11T12:00:00Z");

function health(overrides: Partial<ArchiveHealth> = {}): ArchiveHealth {
  return {
    stalledDays:     0,
    groupsProcessed: 3,
    rowsArchived:    240,
    groupsRemaining: 0,
    at:              "2026-06-11T02:00:00Z", // 10h ago — fresh
    ...overrides,
  };
}

describe("evaluateArchiveHealth", () => {
  it("returns ok when no record exists (fresh env / heartbeat's job)", () => {
    expect(evaluateArchiveHealth(null, NOW)).toBe("ok");
  });

  it("returns ok for a fresh record with progress", () => {
    expect(evaluateArchiveHealth(health(), NOW)).toBe("ok");
  });

  it("returns ok for a fresh record with nothing to archive", () => {
    expect(
      evaluateArchiveHealth(
        health({ groupsProcessed: 0, rowsArchived: 0, groupsRemaining: 0 }),
        NOW,
      ),
    ).toBe("ok");
  });

  it("tolerates a single stalled night (transient failure)", () => {
    expect(
      evaluateArchiveHealth(health({ stalledDays: 1, groupsRemaining: 12 }), NOW),
    ).toBe("ok");
  });

  it("returns stalled at 2 consecutive stalled nights", () => {
    expect(
      evaluateArchiveHealth(health({ stalledDays: 2, groupsRemaining: 12 }), NOW),
    ).toBe("stalled");
  });

  it("returns stale when the record is 48h+ old (archival crashing pre-write)", () => {
    expect(
      evaluateArchiveHealth(health({ at: "2026-06-09T02:00:00Z" }), NOW),
    ).toBe("stale");
  });

  it("prefers stale over stalled — an old counter is not current evidence", () => {
    expect(
      evaluateArchiveHealth(
        health({ stalledDays: 5, at: "2026-06-01T02:00:00Z" }),
        NOW,
      ),
    ).toBe("stale");
  });

  it("a record just under 48h old is not yet stale", () => {
    expect(
      evaluateArchiveHealth(health({ at: "2026-06-09T13:00:00Z" }), NOW), // 47h
    ).toBe("ok");
  });
});

function reaper(overrides: Partial<ReaperHealth> = {}): ReaperHealth {
  return {
    scanned: 4,
    skipped: 2,
    warned:  1,
    revoked: 1,
    failed:  0,
    at:      "2026-06-11T09:00:00Z", // 3h ago — fresh
    ...overrides,
  };
}

describe("evaluateReaperHealth", () => {
  it("returns ok when no record exists (fresh env / heartbeat's job)", () => {
    expect(evaluateReaperHealth(null, NOW)).toBe("ok");
  });

  it("returns ok for a fresh, clean run", () => {
    expect(evaluateReaperHealth(reaper(), NOW)).toBe("ok");
  });

  it("returns ok for a fresh run that revoked and warned with no failures", () => {
    expect(
      evaluateReaperHealth(reaper({ revoked: 7, warned: 3, failed: 0 }), NOW),
    ).toBe("ok");
  });

  it("returns failing when the last run reported revoke failures", () => {
    expect(evaluateReaperHealth(reaper({ failed: 2 }), NOW)).toBe("failing");
  });

  it("returns stale when the record is 48h+ old (daily dispatch broken)", () => {
    expect(
      evaluateReaperHealth(reaper({ at: "2026-06-09T09:00:00Z" }), NOW), // 51h
    ).toBe("stale");
  });

  it("prefers stale over failing — an old failure count is not current evidence", () => {
    expect(
      evaluateReaperHealth(reaper({ failed: 5, at: "2026-06-01T09:00:00Z" }), NOW),
    ).toBe("stale");
  });

  it("a record just under 48h old is not yet stale", () => {
    expect(
      evaluateReaperHealth(reaper({ at: "2026-06-09T13:00:00Z" }), NOW), // 47h
    ).toBe("ok");
  });
});

describe("householdDuplicateItemsToFlag", () => {
  function row(o: Partial<DuplicateScanRow> & Pick<DuplicateScanRow, "user_id" | "plaid_item_id">): DuplicateScanRow {
    return {
      household_id:   "h1",
      institution_id: "ins_1",
      mask:           "1234",
      created_at:     "2026-01-01T00:00:00Z",
      ...o,
    };
  }

  it("flags nothing when each account belongs to a single member", () => {
    const flagged = householdDuplicateItemsToFlag([
      row({ user_id: "a", plaid_item_id: "item-a" }),
      row({ user_id: "b", plaid_item_id: "item-b", mask: "9999" }), // different account
    ]);
    expect(flagged.size).toBe(0);
  });

  it("flags the LATER member's Item and keeps the earliest as canonical", () => {
    const flagged = householdDuplicateItemsToFlag([
      row({ user_id: "a", plaid_item_id: "item-a", created_at: "2026-01-01T00:00:00Z" }),
      row({ user_id: "b", plaid_item_id: "item-b", created_at: "2026-03-01T00:00:00Z" }),
    ]);
    expect([...flagged.entries()]).toEqual([["item-b", "b"]]);
  });

  it("does not flag the same member holding one account on two rows", () => {
    // e.g. duplicate scan rows for the same (member, item) — not a cross-member dup.
    const flagged = householdDuplicateItemsToFlag([
      row({ user_id: "a", plaid_item_id: "item-a" }),
      row({ user_id: "a", plaid_item_id: "item-a" }),
    ]);
    expect(flagged.size).toBe(0);
  });

  it("treats the same mask in DIFFERENT households / institutions as distinct", () => {
    const flagged = householdDuplicateItemsToFlag([
      row({ user_id: "a", plaid_item_id: "item-a", household_id: "h1" }),
      row({ user_id: "b", plaid_item_id: "item-b", household_id: "h2" }), // other household
      row({ user_id: "c", plaid_item_id: "item-c", institution_id: "ins_9" }), // other bank
    ]);
    expect(flagged.size).toBe(0);
  });

  it("flags every later member in a 3-member overlap", () => {
    const flagged = householdDuplicateItemsToFlag([
      row({ user_id: "a", plaid_item_id: "item-a", created_at: "2026-01-01T00:00:00Z" }),
      row({ user_id: "b", plaid_item_id: "item-b", created_at: "2026-02-01T00:00:00Z" }),
      row({ user_id: "c", plaid_item_id: "item-c", created_at: "2026-03-01T00:00:00Z" }),
    ]);
    expect(flagged.size).toBe(2);
    expect(flagged.has("item-b")).toBe(true);
    expect(flagged.has("item-c")).toBe(true);
    expect(flagged.has("item-a")).toBe(false); // earliest stays canonical
  });
});

describe("household margin cost model (lib/plaid/cost-model.ts, via cost-alerts.ts re-export)", () => {
  // env shape the resolver reads (cast loosely — only the cost fields matter).
  type CostEnv = Parameters<typeof resolvePlaidCostRates>[0];
  const env = (o: Partial<Record<string, string>> = {}): CostEnv => o as unknown as CostEnv;

  it("resolves Base vs Plus rates with recurring + investments ON (prod default)", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    // Base never pays the Plus-gated adders, regardless of the feature flags.
    expect(r.otherCostBase).toBeCloseTo(0.30);
    expect(r.investCostBase).toBeCloseTo(0.30);
    // Plus pays base + recurring (non-investment) / base + recurring + investments.
    expect(r.otherCostPlus).toBeCloseTo(0.45);   // 0.30 base + 0.15 recurring
    expect(r.investCostPlus).toBeCloseTo(0.63);  // + 0.18 investments
    // Conservative blended aliases (for callers that can't resolve tier) equal
    // the Plus-tier rate — never understate.
    expect(r.otherCost).toBeCloseTo(r.otherCostPlus);
    expect(r.investCost).toBeCloseTo(r.investCostPlus);
    expect(r.netRevenueBase).toBeCloseTo(8.99);  // default (2026-06-24 repricing: 9.99×0.95−0.50)
    expect(r.netRevenuePlus).toBeCloseTo(15.64); // 16.99×0.95−0.50
    expect(r.netRevenue).toBeCloseTo(r.netRevenueBase);
  });

  it("drops the per-product surcharges when their flags are off", () => {
    const r = resolvePlaidCostRates(env({}));
    expect(r.otherCostBase).toBeCloseTo(0.30);
    expect(r.otherCostPlus).toBeCloseTo(0.30);
    expect(r.investCostBase).toBeCloseTo(0.30);
    expect(r.investCostPlus).toBeCloseTo(0.30);
  });

  it("honors PLAID_COST_PER_ACCOUNT + NET_REVENUE_PER_SUB_USD overrides", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_COST_PER_ACCOUNT: "0.40",
      NET_REVENUE_PER_SUB_USD: "9.00",
      PLAID_RECURRING_ENABLED: "true",
    }));
    expect(r.otherCostBase).toBeCloseTo(0.40);
    expect(r.otherCostPlus).toBeCloseTo(0.55);   // 0.40 + 0.15
    expect(r.netRevenueBase).toBeCloseTo(9.00);
    expect(r.netRevenuePlus).toBeCloseTo(15.64); // Base override doesn't touch Plus
  });

  it("falls back to the legacy PLAID_COST_PER_ITEM when PLAID_COST_PER_ACCOUNT is unset", () => {
    const r = resolvePlaidCostRates(env({ PLAID_COST_PER_ITEM: "0.50" }));
    expect(r.otherCostBase).toBeCloseTo(0.50);
  });

  it("estimates household cost by account mix at Plus rates", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    const plusRates = { ...r, otherCost: r.otherCostPlus, investCost: r.investCostPlus };
    // 18 depository + 2 investment = 18*0.45 + 2*0.63 = 8.10 + 1.26 = 9.36
    expect(estimateHouseholdPlaidCost(18, 2, plusRates)).toBeCloseTo(9.36);
  });

  it("flags a household as margin-negative only at/above its TIER's net revenue", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    const baseRates = { ...r, otherCost: r.otherCostBase, investCost: r.investCostBase, netRevenue: r.netRevenueBase };
    const plusRates = { ...r, otherCost: r.otherCostPlus, investCost: r.investCostPlus, netRevenue: r.netRevenuePlus };

    // Base: 20 accounts * 0.30 = $6.00 → under $8.99 → fine
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(20, 0, baseRates), baseRates)).toBe(false);
    // Base: 30 accounts * 0.30 = $9.00 → at/over $8.99 → negative
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(30, 0, baseRates), baseRates)).toBe(true);
    // Plus: 20 depository + 4 investment = 20*0.45 + 4*0.63 = 9.00 + 2.52 = 11.52 → under $15.64 → fine
    // (the SAME account mix that would have been flagged against the old
    // blended $10.90 constant is no longer negative once correctly priced
    // at the Plus tier's own, higher net revenue)
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(20, 4, plusRates), plusRates)).toBe(false);
    // Plus: 30 depository + 4 investment = 13.50 + 2.52 = 16.02 → over $15.64 → negative
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(30, 4, plusRates), plusRates)).toBe(true);
  });
});
