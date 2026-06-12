/**
 * Proactive hint dismissal — single source of truth for which one-time
 * teachable-moment cards a user has already seen. Backed by
 * `user_hint_dismissals` (migration 0026).
 *
 * Each hint has a stable lowercase-dotted key. Adding a new hint is two
 * lines of code: pick a key, drop a <ProactiveHint hintKey="…"> into the
 * page. The hint renders once; the user clicks "Got it"; it never shows
 * again for that user.
 *
 * Keys live in HINT_KEYS so the typo-prone string literals are caught at
 * compile time. If a key is retired, leave its row in HINT_KEYS but
 * comment it — dismiss rows for retired keys are harmless and tiny.
 */

import type { CompoundEnv } from "@/lib/db/env";

export const HINT_KEYS = {
  safeToSpendNegative:  "dashboard.safe_to_spend_negative",
  lowAiConfidence:      "transactions.low_ai_confidence",
  rolloverCarried:      "budget.rollover_carried",
  priceHikeDetected:    "subscriptions.price_hike_detected",
  staleSubscription:    "subscriptions.stale_detected",
  roundupAvailable:     "dashboard.roundup_available",
} as const;

export type HintKey = typeof HINT_KEYS[keyof typeof HINT_KEYS];

/**
 * Month-scoped dismissal keys for the subscriptions page's attention cards
 * (creep / price-hike / possibly-cancelled rollups). Unlike one-shot hints,
 * these resurface each calendar month — the data windows behind them shift
 * monthly — so the key embeds the month and a fresh month means a fresh
 * (undismissed) key. Old rows accumulate at ≤3/month per user; harmless.
 */
export type SubscriptionAlert = "creep" | "price_hikes" | "stale";

export function subscriptionAlertHintKey(alert: SubscriptionAlert, month: string /* YYYY-MM */): string {
  return `subscriptions.alert_${alert}.${month.replace("-", "_")}`;
}

/**
 * Per-restore dismissal key for the "gap-period transactions need review"
 * dashboard banner (Sprint 5 method-change restore). Keyed by the restore
 * date so a LATER restore surfaces a fresh banner; dismissing one never
 * hides the next. Old rows accumulate at most one per restore; harmless.
 */
export function gapReviewHintKey(gapEnd: string /* YYYY-MM-DD */): string {
  return `budget.gap_review.${gapEnd.replaceAll("-", "_")}`;
}

/**
 * Fetch the set of hint keys this user has already dismissed. One cheap
 * query — under 10 rows in steady state, so no caching needed. Returns
 * a Set for O(1) `has()` checks at the call site.
 */
export async function getDismissedHints(
  userId: string,
  env: CompoundEnv,
): Promise<Set<string>> {
  const res = await env.DB_CORE
    .prepare("SELECT hint_key FROM user_hint_dismissals WHERE user_id = ?")
    .bind(userId)
    .all<{ hint_key: string }>();
  return new Set((res.results ?? []).map((r) => r.hint_key));
}
