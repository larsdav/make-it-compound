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
 *   npx wrangler kv key put flag:budget_methodology_fifty_thirty_twenty 1 --binding KV_CACHE --remote [--env dev]
 *   npx wrangler kv key put flag:budget_methodology_custom 1 --binding KV_CACHE --remote [--env dev]
 *
 * Custom has a SECOND gate beyond the flag: a client can only be onboarded
 * onto it when their coach has an active custom_method_templates row (checked
 * by the picker/onboarding surfaces via coachHasActiveCustomTemplate).
 *
 * The flags gate NEW entry points only (picker options, coach settings
 * options, the onboarding flows). Users who already have a budget_setup row
 * on a flagged method keep working if the flag is later disabled —
 * dashboards and coach surfaces never check it.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { IMPLEMENTED_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

const ZERO_BASED_FLAG_KEY          = "flag:budget_methodology_zero_based";
const FIFTY_THIRTY_TWENTY_FLAG_KEY = "flag:budget_methodology_fifty_thirty_twenty";
const CUSTOM_FLAG_KEY              = "flag:budget_methodology_custom";

async function flagEnabled(env: CompoundEnv, key: string): Promise<boolean> {
  try {
    return (await env.KV_CACHE.get(key)) === "1";
  } catch {
    return false; // KV hiccup → treat as disabled; existing users are unaffected
  }
}

export async function isZeroBasedEnabled(env: CompoundEnv): Promise<boolean> {
  return flagEnabled(env, ZERO_BASED_FLAG_KEY);
}

export async function isFiftyThirtyTwentyEnabled(env: CompoundEnv): Promise<boolean> {
  return flagEnabled(env, FIFTY_THIRTY_TWENTY_FLAG_KEY);
}

export async function isCustomEnabled(env: CompoundEnv): Promise<boolean> {
  return flagEnabled(env, CUSTOM_FLAG_KEY);
}

/** Implemented methods currently open for new setup, in display order.
 *  Custom appearing here means the FLAG is on — client-facing surfaces must
 *  additionally check coachHasActiveCustomTemplate for the client's coach. */
export async function getAvailableBudgetMethods(env: CompoundEnv): Promise<BudgetMethod[]> {
  const [zeroBased, fiftyThirtyTwenty, custom] = await Promise.all([
    isZeroBasedEnabled(env),
    isFiftyThirtyTwentyEnabled(env),
    isCustomEnabled(env),
  ]);
  return IMPLEMENTED_METHODS.filter((m) => {
    if (m === "zero_based")          return zeroBased;
    if (m === "fifty_thirty_twenty") return fiftyThirtyTwenty;
    if (m === "custom")              return custom;
    return true;
  });
}

/** Second gate for custom: the coach must have an active template before any
 *  client can be onboarded onto (or defaulted to) the custom method. */
export async function coachHasActiveCustomTemplate(
  env: CompoundEnv,
  coachId: string,
): Promise<boolean> {
  const row = await env.DB_CORE
    .prepare("SELECT id FROM custom_method_templates WHERE coach_id = ? AND is_active = 1 LIMIT 1")
    .bind(coachId)
    .first<{ id: string }>();
  return !!row;
}

/** Both custom gates from the CLIENT's side: flag on AND an active coach
 *  connection whose coach has an active template. */
export async function customAvailableForClient(
  env: CompoundEnv,
  userId: string,
): Promise<boolean> {
  if (!(await isCustomEnabled(env))) return false;
  const connection = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
    .bind(userId)
    .first<{ coach_id: string }>();
  if (!connection) return false;
  return coachHasActiveCustomTemplate(env, connection.coach_id);
}
