/**
 * Plaid unit-economics — single source of truth for per-account Plaid costs,
 * the Recurring/Investments product adders, and Paddle net-revenue-per-sub.
 *
 * Two very different call contexts need these numbers:
 *   - lib/admin/metrics.ts runs inside Next.js (the main worker) and reads
 *     `process.env`.
 *   - src/workers/cron/cost-alerts.ts runs on the consumer worker (no
 *     `process.env` semantics of its own — nodejs_compat mirrors wrangler
 *     `vars` into it, but the file's existing style reads its own typed
 *     `CostAlertEnv` object instead) and passes that object around.
 *
 * Every resolver below takes a plain `PlaidCostEnvVars`-shaped object — just
 * the handful of string fields it reads — so either context can call it
 * directly: `process.env` and `CostAlertEnv` both satisfy this structurally
 * (TypeScript doesn't require the source type to declare every optional
 * field). Before this module existed, cost-alerts.ts and lib/admin/metrics.ts
 * each hardcoded their own copy of these rates and had drifted (cost-alerts.ts
 * was missing the legacy PLAID_COST_PER_ITEM fallback metrics.ts already had,
 * and neither knew Recurring/Investments are now Plus-tier-only products).
 */

// ── Env surface ──────────────────────────────────────────────────────────────

export interface PlaidCostEnvVars {
  PLAID_COST_PER_ACCOUNT?: string;
  /** Legacy alias, read as a fallback when PLAID_COST_PER_ACCOUNT is unset —
   *  kept for backwards compat with existing worker secrets. */
  PLAID_COST_PER_ITEM?: string;
  PLAID_COST_REFRESH_PER_CALL?: string;
  PLAID_RECURRING_ENABLED?: string;
  PLAID_INVESTMENTS_ENABLED?: string;
  /** Net monthly revenue per BASE-tier consumer sub (after Paddle fees).
   *  Overrides NET_REVENUE_BASE_DEFAULT_USD. There is no equivalent override
   *  for the Plus tier yet — only Base pricing has needed runtime tuning so
   *  far; add one if that changes. */
  NET_REVENUE_PER_SUB_USD?: string;
}

/**
 * Adapter for the `process.env` call context (lib/admin/metrics.ts, running
 * in Next.js). `NodeJS.ProcessEnv` does NOT structurally satisfy
 * `PlaidCostEnvVars` as far as TypeScript is concerned — every field on
 * `PlaidCostEnvVars` is optional, which makes it a "weak type," and
 * TypeScript's weak-type check requires at least one property in common
 * between source and target before allowing the assignment (ProcessEnv's
 * index signature doesn't count as a literal property match). Rather than
 * fight that with a type-assertion, pluck the handful of fields explicitly —
 * more robust against @types/node changes anyway.
 */
export function costEnvFromProcessEnv(env: NodeJS.ProcessEnv = process.env): PlaidCostEnvVars {
  return {
    PLAID_COST_PER_ACCOUNT:      env.PLAID_COST_PER_ACCOUNT,
    PLAID_COST_PER_ITEM:         env.PLAID_COST_PER_ITEM,
    PLAID_COST_REFRESH_PER_CALL: env.PLAID_COST_REFRESH_PER_CALL,
    PLAID_RECURRING_ENABLED:     env.PLAID_RECURRING_ENABLED,
    PLAID_INVESTMENTS_ENABLED:   env.PLAID_INVESTMENTS_ENABLED,
    NET_REVENUE_PER_SUB_USD:     env.NET_REVENUE_PER_SUB_USD,
  };
}

// ── Plaid per-unit rates (Plaid 2026 dashboard pricing) ─────────────────────

/** $/account/month base rate — Transactions product (every account). */
export const PLAID_BASE_COST_DEFAULT_USD = 0.30;
/**
 * $/account/month Recurring Transactions adder. PLUS-TIER ACCOUNTS ONLY: the
 * sync choke point (lib/plaid/recurring.ts syncRecurringStreams) is gated on
 * PLAID_RECURRING_ENABLED alone, but recurring's *caller* only fires it for a
 * Plus-tier item owner (household tier inheritance via isPlusTier) — a Base
 * account never initializes this product at Plaid regardless of the flag.
 */
export const PLAID_RECURRING_COST_USD = 0.15;
/**
 * $/investment-account/month Investments Holdings adder. PLUS-TIER ONLY —
 * lib/plaid/investments.ts syncInvestmentHoldings gates on isPlusTier before
 * ever calling /investments/holdings/get.
 */
export const PLAID_INVESTMENTS_COST_USD = 0.18;
/** $/call — Transactions Refresh (/api/plaid/refresh-balance). */
export const PLAID_REFRESH_COST_PER_CALL_DEFAULT_USD = 0.12;

// ── Paddle MoR fee (sole processor since 2026-06-16) ────────────────────────

/** Paddle's Merchant-of-Record fee: 5% + $0.50/charge. It absorbs the
 *  underlying card-network fees + sales-tax/VAT remittance, so the all-in
 *  rate is higher than a raw card processor's 2.9% + $0.30. */
export const PADDLE_FEE_PCT = 0.05;
export const PADDLE_FEE_PER_CHARGE_USD = 0.50;

/**
 * Net monthly revenue per consumer sub after Paddle fees, by plan tier.
 *   Base: 9.99 × 0.95 − 0.50 = 8.99   (2026-06-24 repricing; was $12 → 10.90)
 *   Plus: 16.99 × 0.95 − 0.50 = 15.6405 → 15.64
 * Base is env-overridable (NET_REVENUE_PER_SUB_USD, since it's the constant
 * that's needed tuning so far); Plus is a fixed constant for now. Recalibrate
 * both here first if either price changes — see
 * app/(main)/_home/pricing-constants.ts for the live PRICE_* values (not
 * imported here to keep this module free of any Next.js-specific import
 * graph, since the consumer worker bundles it too).
 */
export const NET_REVENUE_BASE_DEFAULT_USD = 8.99;
export const NET_REVENUE_PLUS_DEFAULT_USD = 15.64;

/** cost >= revenue * this fraction ⇒ margin-negative. 1.0 = break-even. */
export const HOUSEHOLD_MARGIN_ALERT_FRACTION = 1.0;

// ── Resolvers (pure, env-aware, testable) ───────────────────────────────────

function parseOverride(raw: string | undefined, fallback: number, allowZero: boolean): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return allowZero ? (n >= 0 ? n : fallback) : (n > 0 ? n : fallback);
}

/**
 * Override via env: PLAID_COST_PER_ACCOUNT (preferred) — falls back to the
 * legacy PLAID_COST_PER_ITEM if set, then to the default ($0.30). Zero is
 * accepted as an explicit override (e.g. a sandboxed cost model).
 */
export function resolvePlaidBaseCostPerAccount(envVars: PlaidCostEnvVars): number {
  const raw = envVars.PLAID_COST_PER_ACCOUNT ?? envVars.PLAID_COST_PER_ITEM;
  return parseOverride(raw, PLAID_BASE_COST_DEFAULT_USD, true);
}

/** Same env-override pattern for the refresh-balance per-call rate. */
export function resolvePlaidRefreshCostPerCall(envVars: PlaidCostEnvVars): number {
  return parseOverride(envVars.PLAID_COST_REFRESH_PER_CALL, PLAID_REFRESH_COST_PER_CALL_DEFAULT_USD, true);
}

/** Base-tier net revenue, honoring the NET_REVENUE_PER_SUB_USD override. An
 *  explicit "0" is rejected (nonsensical for net revenue) and falls back to
 *  the default, unlike the Plaid cost overrides above. */
export function resolveNetRevenueBase(envVars: PlaidCostEnvVars): number {
  return parseOverride(envVars.NET_REVENUE_PER_SUB_USD, NET_REVENUE_BASE_DEFAULT_USD, false);
}

/** Per-account monthly Plaid rates + net revenue, split by plan tier. */
export interface PlaidCostRates {
  /** Non-investment account, BASE tier — base rate only (Recurring is
   *  Plus-gated, so Base never pays it regardless of the feature flag). */
  otherCostBase: number;
  /** Non-investment account, PLUS tier — base + Recurring (if enabled). */
  otherCostPlus: number;
  /** Investment account, BASE tier — same as otherCostBase. The Investments
   *  PRODUCT (the billable Holdings call) never fires for Base; a Base
   *  investment-type account still syncs via the cheap balance product. */
  investCostBase: number;
  /** Investment account, PLUS tier — base + Recurring + Investments (if
   *  each is enabled). */
  investCostPlus: number;
  /** Conservative blended per-account rate (= otherCostPlus) for callers that
   *  can't resolve tier per row. Never understates cost. */
  otherCost: number;
  /** Conservative blended per-investment-account rate (= investCostPlus). */
  investCost: number;
  /** Net monthly revenue, base tier (env-overridable). */
  netRevenueBase: number;
  /** Net monthly revenue, plus tier. */
  netRevenuePlus: number;
  /** Conservative default net revenue (= netRevenueBase — the lower figure,
   *  so a margin check using this alone trips earlier, never later). */
  netRevenue: number;
}

export function resolvePlaidCostRates(envVars: PlaidCostEnvVars): PlaidCostRates {
  const base           = resolvePlaidBaseCostPerAccount(envVars);
  const recurringOn    = envVars.PLAID_RECURRING_ENABLED === "true";
  const investmentsOn  = envVars.PLAID_INVESTMENTS_ENABLED === "true";
  const recurringAdd   = recurringOn   ? PLAID_RECURRING_COST_USD   : 0;
  const investmentsAdd = investmentsOn ? PLAID_INVESTMENTS_COST_USD : 0;

  const otherCostBase  = base;
  const otherCostPlus  = base + recurringAdd;
  const investCostBase = base;
  const investCostPlus = base + recurringAdd + investmentsAdd;

  const netRevenueBase = resolveNetRevenueBase(envVars);
  const netRevenuePlus = NET_REVENUE_PLUS_DEFAULT_USD;

  return {
    otherCostBase,
    otherCostPlus,
    investCostBase,
    investCostPlus,
    otherCost:  otherCostPlus,
    investCost: investCostPlus,
    netRevenueBase,
    netRevenuePlus,
    netRevenue: netRevenueBase,
  };
}

/** Estimated monthly Plaid $ for an account mix given a set of rates (pick
 *  the tier-appropriate `otherCost`/`investCost` pair before calling). */
export function estimateHouseholdPlaidCost(
  otherAccounts:  number,
  investAccounts: number,
  rates:          PlaidCostRates,
): number {
  return otherAccounts * rates.otherCost + investAccounts * rates.investCost;
}

/**
 * Blend a flat active-account count with a Plus-tier subset (and that
 * subset's investment-type sub-subset) into a total estimated monthly Plaid
 * cost, applying Base rates to the non-Plus remainder and Plus rates (which
 * include the Recurring/Investments adders where enabled) to the Plus
 * subset. Used by lib/admin/metrics.ts's admin-dashboard cost estimate,
 * where exact per-account tier attribution isn't available — `plusAccounts`/
 * `plusInvestAccounts` come from a conservative (own-sub OR household-owner-
 * sub) Plus-tier count, not a full per-account resolution.
 */
export function blendPlaidMonthlyCost(
  totalAccounts:          number,
  plusAccounts:           number,
  plusInvestAccounts:     number,
  rates:                  PlaidCostRates,
): number {
  const nonPlusAccounts = Math.max(0, totalAccounts - plusAccounts);
  const plusOtherAccounts = Math.max(0, plusAccounts - plusInvestAccounts);
  return (
    nonPlusAccounts      * rates.otherCostBase +
    plusOtherAccounts    * rates.otherCostPlus +
    plusInvestAccounts   * rates.investCostPlus
  );
}

/** True when estimated cost reaches the margin alarm for the given rates'
 *  `netRevenue` (pick the tier-appropriate value before calling). */
export function isHouseholdMarginNegative(estCost: number, rates: PlaidCostRates): boolean {
  return estCost >= rates.netRevenue * HOUSEHOLD_MARGIN_ALERT_FRACTION;
}

/**
 * Given a subscription row's status + plan_tier (nullable — no row / no
 * household owner sub), returns whether it currently GRANTS Plus tier.
 * Mirrors lib/billing/tier.ts's private isGrantingPlus predicate — duplicated
 * here (rather than imported) because callers of this module resolve tier in
 * bulk from an already-joined SQL row, not per-user via lib/billing/tier.ts's
 * isPlusTier (which would mean one extra D1 round-trip per row). If the
 * granting rule ever changes there, mirror it here too.
 */
export function isGrantingPlusTier(sub: { status: string | null; plan_tier: string | null }): boolean {
  return (sub.status === "active" || sub.status === "trialing") && sub.plan_tier === "plus";
}
