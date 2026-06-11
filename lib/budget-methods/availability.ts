/**
 * Budget-method availability — which methods a user/coach can be onboarded
 * onto right now.
 *
 * There is no in-code feature_flags table (the old lib/features.ts system was
 * removed), so the zero-based rollout gate is a KV kill-switch, same pattern
 * as the mobile UpdateGate version keys. Unset = DISABLED (fail closed for a
 * brand-new method; Plan Ahead shipped unflagged in Sprint 1 and stays
 * always-on).
 *
 * Enable per env:
 *   npx wrangler kv key put flag:budget_methodology_zero_based 1 --binding KV_CACHE --remote [--env dev]
 *
 * The flag gates NEW entry points only (picker options, coach settings
 * options, the /app/onboarding/zero-based flow). Users who already have a
 * zero_based budget_setup row keep working if the flag is later disabled —
 * dashboards and coach surfaces never check it.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { IMPLEMENTED_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

const ZERO_BASED_FLAG_KEY = "flag:budget_methodology_zero_based";

export async function isZeroBasedEnabled(env: CompoundEnv): Promise<boolean> {
  try {
    return (await env.KV_CACHE.get(ZERO_BASED_FLAG_KEY)) === "1";
  } catch {
    return false; // KV hiccup → treat as disabled; existing users are unaffected
  }
}

/** Implemented methods currently open for new setup, in display order. */
export async function getAvailableBudgetMethods(env: CompoundEnv): Promise<BudgetMethod[]> {
  const zeroBased = await isZeroBasedEnabled(env);
  return IMPLEMENTED_METHODS.filter((m) => m !== "zero_based" || zeroBased);
}
