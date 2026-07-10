/**
 * Tests for lib/admin/metrics.ts's testable (non-D1) surface.
 *
 * fetchCostMetrics()/fetchEnrichMetrics() themselves aren't unit-tested here —
 * they run ~20 parallel D1/KV queries via getEnvAsync() (a Cloudflare-context
 * seam), which would need a large, order-sensitive mock to exercise
 * meaningfully. Instead this covers the pieces that changed with the Plaid
 * cost-model refactor and are cleanly pure:
 *   - plaidCostPerAccount() / plaidCostRefreshPerCall() — process.env-driven
 *     resolvers, now delegating to lib/plaid/cost-model.ts.
 *   - The re-exported/aliased constants (Paddle fee, Plaid defaults).
 *   - blendPlaidMonthlyCost (lib/plaid/cost-model.ts) — the actual NEW
 *     arithmetic behind the admin dashboard's tier-aware plaidMonthlyCost
 *     estimate, fully pure and directly testable without any D1 mocking.
 */

import {
  plaidCostPerAccount,
  plaidCostRefreshPerCall,
  DEFAULT_PLAID_COST_PER_ACCOUNT_USD,
  DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD,
  PADDLE_FEE_PCT,
  PADDLE_FEE_PER_CHARGE_USD,
  RESEND_PLAN_LIMIT,
  currentPeriodMonth,
  formatUsd,
  formatBytes,
  formatPct,
} from "@/lib/admin/metrics";
import { resolvePlaidCostRates, blendPlaidMonthlyCost } from "@/lib/plaid/cost-model";

const ENV_KEYS = [
  "PLAID_COST_PER_ACCOUNT",
  "PLAID_COST_PER_ITEM",
  "PLAID_COST_REFRESH_PER_CALL",
] as const;
const orig: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) orig[k] = process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (orig[k] === undefined) delete process.env[k];
    else process.env[k] = orig[k];
  }
});

describe("plaidCostPerAccount", () => {
  it("defaults to $0.30", () => {
    delete process.env.PLAID_COST_PER_ACCOUNT;
    delete process.env.PLAID_COST_PER_ITEM;
    expect(plaidCostPerAccount()).toBeCloseTo(0.30);
  });

  it("honors PLAID_COST_PER_ACCOUNT", () => {
    process.env.PLAID_COST_PER_ACCOUNT = "0.55";
    expect(plaidCostPerAccount()).toBeCloseTo(0.55);
  });

  it("falls back to the legacy PLAID_COST_PER_ITEM when PLAID_COST_PER_ACCOUNT is unset", () => {
    delete process.env.PLAID_COST_PER_ACCOUNT;
    process.env.PLAID_COST_PER_ITEM = "0.42";
    expect(plaidCostPerAccount()).toBeCloseTo(0.42);
  });

  it("prefers PLAID_COST_PER_ACCOUNT over the legacy alias when both are set", () => {
    process.env.PLAID_COST_PER_ACCOUNT = "0.60";
    process.env.PLAID_COST_PER_ITEM = "0.10";
    expect(plaidCostPerAccount()).toBeCloseTo(0.60);
  });
});

describe("plaidCostRefreshPerCall", () => {
  it("defaults to $0.12", () => {
    delete process.env.PLAID_COST_REFRESH_PER_CALL;
    expect(plaidCostRefreshPerCall()).toBeCloseTo(0.12);
  });

  it("honors an override", () => {
    process.env.PLAID_COST_REFRESH_PER_CALL = "0.20";
    expect(plaidCostRefreshPerCall()).toBeCloseTo(0.20);
  });
});

describe("re-exported / aliased constants", () => {
  it("mirrors lib/plaid/cost-model.ts's defaults", () => {
    expect(DEFAULT_PLAID_COST_PER_ACCOUNT_USD).toBeCloseTo(0.30);
    expect(DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD).toBeCloseTo(0.12);
    expect(PADDLE_FEE_PCT).toBeCloseTo(0.05);
    expect(PADDLE_FEE_PER_CHARGE_USD).toBeCloseTo(0.50);
  });

  it("RESEND_PLAN_LIMIT is the free-tier default (3000)", () => {
    expect(RESEND_PLAN_LIMIT).toBe(3000);
  });
});

describe("currentPeriodMonth", () => {
  it("formats as YYYY-MM in UTC", () => {
    expect(currentPeriodMonth(new Date("2026-07-10T23:59:00Z"))).toBe("2026-07");
    expect(currentPeriodMonth(new Date("2026-01-05T00:00:00Z"))).toBe("2026-01");
  });
});

describe("formatters", () => {
  it("formatUsd renders a dollar-prefixed, locale-formatted string", () => {
    expect(formatUsd(1234.5)).toBe("$1,234.5");
    expect(formatUsd(0)).toBe("$0");
  });

  it("formatBytes scales to the right unit", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.00 GB");
  });

  it("formatPct renders a percentage, and an em dash for null/NaN", () => {
    expect(formatPct(0.5)).toBe("50.0%");
    expect(formatPct(null)).toBe("—");
    expect(formatPct(NaN)).toBe("—");
  });
});

// ── blendPlaidMonthlyCost — the new tier-aware admin-dashboard cost math ────

describe("blendPlaidMonthlyCost (lib/plaid/cost-model.ts)", () => {
  it("applies the flat Base rate when there are no Plus-tier accounts", () => {
    const rates = resolvePlaidCostRates({});
    // 100 accounts, none Plus-tier, no adders enabled anywhere → 100 * 0.30
    expect(blendPlaidMonthlyCost(100, 0, 0, rates)).toBeCloseTo(30);
  });

  it("adds the Recurring adder ONLY for the Plus-tier bucket, never the Base remainder", () => {
    const rates = resolvePlaidCostRates({ PLAID_RECURRING_ENABLED: "true" });
    // 100 total, 20 Plus-tier (all non-investment): 80 Base * 0.30 + 20 Plus * 0.45
    expect(blendPlaidMonthlyCost(100, 20, 0, rates)).toBeCloseTo(80 * 0.30 + 20 * 0.45);
  });

  it("adds the Investments adder only for the Plus-tier investment-account sub-bucket", () => {
    const rates = resolvePlaidCostRates({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    });
    // 100 total, 20 Plus-tier of which 5 are investment accounts:
    // 80 Base * 0.30 + 15 Plus-non-invest * 0.45 + 5 Plus-invest * 0.63
    const expected = 80 * 0.30 + 15 * 0.45 + 5 * 0.63;
    expect(blendPlaidMonthlyCost(100, 20, 5, rates)).toBeCloseTo(expected);
  });

  it("never understates cost from a bad plusInvestAccounts > plusAccounts input (clamped, not negative)", () => {
    const rates = resolvePlaidCostRates({ PLAID_INVESTMENTS_ENABLED: "true" });
    expect(() => blendPlaidMonthlyCost(10, 3, 5, rates)).not.toThrow();
    expect(blendPlaidMonthlyCost(10, 3, 5, rates)).toBeGreaterThan(0);
  });

  it("treats an all-Plus, all-investment population as the ceiling case", () => {
    const rates = resolvePlaidCostRates({
      PLAID_RECURRING_ENABLED: "true",
      PLAID_INVESTMENTS_ENABLED: "true",
    });
    expect(blendPlaidMonthlyCost(10, 10, 10, rates)).toBeCloseTo(10 * rates.investCostPlus);
  });
});
