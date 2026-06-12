/**
 * Dashboard query definitions for the method-aware product events (Gap 4).
 *
 * These are typed builders for the Cloudflare Workers Analytics Engine SQL
 * API — NOT wired to any UI. Run them against the account's SQL endpoint:
 *
 *   POST https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/analytics_engine/sql
 *   Authorization: Bearer <token with Account Analytics:Read>
 *   body: the SQL string
 *
 * Dataset: `compound_events` (prod) / `compound_events_dev` (dev) — pass the
 * right one per env. Datapoint slot map (lib/analytics/events.ts):
 *
 *   blob1 = event name   blob2/index1 = primary actor UUID   blob3 = coachId
 *   blob4 = metadata JSON (method, source, step_name, …)     double1 = value
 *
 * AE notes:
 *   - Events are written UNsampled at our volume, but always aggregate with
 *     SUM(_sample_interval) instead of COUNT(*) so queries stay correct if
 *     AE ever samples a hot key (see lib/analytics/metric.ts header).
 *   - blob4 is a JSON string; AE SQL has no JSON functions, so dimensions are
 *     extracted by simple substring matching on the stable `"key":"value"`
 *     serialization trackEvent produces. Helpers below centralize that.
 *   - method.restore_declined is DERIVED (restore_offered − restored): the
 *     decline is pure client navigation with no server seam.
 */

import { BUDGET_METHODS } from "@/lib/budget-methods/types";

export const ANALYTICS_DATASETS = {
  production: "compound_events",
  dev:        "compound_events_dev",
} as const;

export interface QueryOptions {
  dataset?: string;
  /** Look-back window in days. Default 30. */
  days?: number;
}

function opts(o?: QueryOptions): { dataset: string; days: number } {
  return { dataset: o?.dataset ?? ANALYTICS_DATASETS.production, days: o?.days ?? 30 };
}

/** blob4 metadata is the stable JSON `JSON.stringify` of string values —
 *  match a dimension with a position-independent substring. */
function metaEquals(key: string, value: string): string {
  return `position(blob4, '"${key}":"${value}"') > 0`;
}

/** Per-method CASE expression over the metadata blob — the GROUP BY axis for
 *  every method-segmented query. */
function methodCase(alias = "method"): string {
  const arms = BUDGET_METHODS
    .map((m) => `WHEN ${metaEquals("method", m)} THEN '${m}'`)
    .join(" ");
  return `CASE ${arms} ELSE 'none' END AS ${alias}`;
}

/**
 * 1. Onboarding completion rate by method.
 * One row per (event, method); completion rate per method =
 * users(onboarding.completed) / users(onboarding.method_selected).
 * The single most important post-launch funnel.
 */
export function onboardingCompletionRateByMethod(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT blob1 AS event, ${methodCase()},
       COUNT(DISTINCT index1) AS users,
       SUM(_sample_interval) AS events
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 IN ('onboarding.method_selected', 'onboarding.completed')
GROUP BY blob1, method
ORDER BY method, event`.trim();
}

/**
 * 2. Method distribution — share of active users per method, measured by
 * who actually opens the dashboard (one row per method; % = users / total).
 */
export function methodDistribution(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT ${methodCase()},
       COUNT(DISTINCT index1) AS users
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 = 'dashboard.viewed'
GROUP BY method
ORDER BY users DESC`.trim();
}

/**
 * 3. Onboarding abandonment by step — where users drop off, per method.
 * step_completed events grouped by (method, step double1); compare adjacent
 * step user counts to find the leak, and onboarding.abandoned for users who
 * never came back at all.
 */
export function onboardingAbandonmentByStep(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT ${methodCase()},
       blob1 AS event,
       double1 AS step,
       COUNT(DISTINCT index1) AS users
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 IN ('onboarding.step_completed', 'onboarding.abandoned')
GROUP BY method, blob1, step
ORDER BY method, event, step`.trim();
}

/**
 * 4. Method change frequency + most common transitions.
 * One row per (from_method → to_method) pair, plus who initiated it.
 */
export function methodChangeTransitions(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  const fromCase = `CASE ${BUDGET_METHODS.map((m) => `WHEN ${metaEquals("from_method", m)} THEN '${m}'`).join(" ")} ELSE 'none' END AS from_method`;
  const toCase   = `CASE ${BUDGET_METHODS.map((m) => `WHEN ${metaEquals("to_method", m)} THEN '${m}'`).join(" ")} ELSE 'none' END AS to_method`;
  return `
SELECT ${fromCase}, ${toCase},
       CASE WHEN ${metaEquals("changed_by", "coach")} THEN 'coach' ELSE 'user' END AS changed_by,
       SUM(_sample_interval) AS changes,
       COUNT(DISTINCT index1) AS users
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 = 'method.changed'
GROUP BY from_method, to_method, changed_by
ORDER BY changes DESC`.trim();
}

/**
 * 5. Household adoption — invite funnel counts. Adoption rate =
 * users(household.invite_accepted) / total active users, where "total
 * active" comes from query 2's dashboard.viewed denominator.
 */
export function householdAdoptionFunnel(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT blob1 AS event,
       SUM(_sample_interval) AS events,
       COUNT(DISTINCT index1) AS owners,
       AVG(double1) AS avg_hours_to_accept
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 IN ('household.invite_sent', 'household.invite_accepted',
                'household.invite_expired', 'household.partner_removed')
GROUP BY blob1`.trim();
}

/**
 * 6. AI session-prep usage — volume per coach, cache hit rate, success rate,
 * segmented by the client's method. (Latency rides
 * ai.spending_summary_generated's double1, not this event.)
 */
export function sessionPrepUsage(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT ${methodCase()},
       CASE WHEN ${metaEquals("success", "true")} THEN 'success' ELSE 'failure' END AS outcome,
       CASE WHEN ${metaEquals("was_cached", "true")} THEN 'cached' ELSE 'generated' END AS cache,
       SUM(_sample_interval) AS preps,
       COUNT(DISTINCT blob3) AS coaches
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 = 'coach.session_prep_generated'
GROUP BY method, outcome, cache
ORDER BY preps DESC`.trim();
}

/**
 * 7. Sinking-fund creation depth — funds created per Plan Ahead user.
 * "% of Plan Ahead users with 2+ funds" = rows with funds >= 2 over total
 * rows here, against query 2's plan_ahead user count as the denominator for
 * users who created none.
 */
export function sinkingFundCreationDepth(o?: QueryOptions): string {
  const { dataset, days } = opts(o);
  return `
SELECT index1 AS user_id,
       SUM(_sample_interval) AS funds,
       AVG(double1) AS avg_monthly_contribution_cents
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob1 = 'sinking_fund.created'
GROUP BY user_id
ORDER BY funds DESC
LIMIT 1000`.trim();
}

/** Convenience map for ops scripts / the admin analytics-test harness. */
export const DASHBOARD_QUERIES: Record<string, (o?: QueryOptions) => string> = {
  onboardingCompletionRateByMethod,
  methodDistribution,
  onboardingAbandonmentByStep,
  methodChangeTransitions,
  householdAdoptionFunnel,
  sessionPrepUsage,
  sinkingFundCreationDepth,
};
