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

describe("household margin cost model", () => {
  // env shape the resolver reads (cast loosely — only the cost fields matter).
  type CostEnv = Parameters<typeof resolvePlaidCostRates>[0];
  const env = (o: Partial<Record<string, string>> = {}): CostEnv => o as unknown as CostEnv;

  it("resolves rates with recurring + investments ON (prod default)", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    expect(r.otherCost).toBeCloseTo(0.45);   // 0.30 base + 0.15 recurring
    expect(r.investCost).toBeCloseTo(0.63);  // + 0.18 investments
    expect(r.netRevenue).toBeCloseTo(10.90); // default
  });

  it("drops the per-product surcharges when their flags are off", () => {
    const r = resolvePlaidCostRates(env({}));
    expect(r.otherCost).toBeCloseTo(0.30);
    expect(r.investCost).toBeCloseTo(0.30);
  });

  it("honors PLAID_COST_PER_ACCOUNT + NET_REVENUE_PER_SUB_USD overrides", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_COST_PER_ACCOUNT: "0.40",
      NET_REVENUE_PER_SUB_USD: "9.00",
      PLAID_RECURRING_ENABLED: "true",
    }));
    expect(r.otherCost).toBeCloseTo(0.55);   // 0.40 + 0.15
    expect(r.netRevenue).toBeCloseTo(9.00);
  });

  it("estimates household cost by account mix", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    // 18 depository + 2 investment = 18*0.45 + 2*0.63 = 8.10 + 1.26 = 9.36
    expect(estimateHouseholdPlaidCost(18, 2, r)).toBeCloseTo(9.36);
  });

  it("flags a household as margin-negative only at/above net revenue", () => {
    const r = resolvePlaidCostRates(env({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    }));
    // 20 depository = $9.00 → under $10.90 → fine
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(20, 0, r), r)).toBe(false);
    // 20 depository + 4 investment = 9.00 + 2.52 = 11.52 → over $10.90 → negative
    expect(isHouseholdMarginNegative(estimateHouseholdPlaidCost(20, 4, r), r)).toBe(true);
  });
});
