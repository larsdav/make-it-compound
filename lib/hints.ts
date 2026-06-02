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
