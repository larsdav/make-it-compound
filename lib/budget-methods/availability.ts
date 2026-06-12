/**
 * Budget-method availability — which methods a user/coach can be onboarded
 * onto right now.
 *
 * All five methods (plan_ahead, zero_based, fifty_thirty_twenty, custom,
 * pay_yourself_first) are LIVE — the per-method KV rollout kill-switches
 * (flag:budget_methodology_*) were removed with the flags' code. Do not add
 * new feature flags for budget-method features; methods ship live, and
 * access control is coach_settings.allow_client_choice +
 * coach_connections.budget_method where needed.
 *
 * The ONE remaining availability gate is custom's: a coach-defined method
 * needs a coach with an ACTIVE custom_method_templates row before a client
 * can be onboarded onto (or defaulted/assigned to) it.
 */

import type { CompoundEnv } from "@/lib/db/env";

/** Gate for custom: the coach must have an active template before any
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

/** Why custom is unavailable to a client — drives the picker's lock copy.
 *  Stable wire values (mobile branches on them): 'requires_coach' = no active
 *  coach connection at all; 'no_coach_template' = coached, but the coach has
 *  no active custom template. */
export type CustomUnavailableReason = "requires_coach" | "no_coach_template";

export interface CustomAvailability {
  available: boolean;
  /** Set only when available is false. */
  reason: CustomUnavailableReason | null;
}

/** The custom gate from the CLIENT's side, with the reason when it fails:
 *  an active coach connection whose coach has an active template. */
export async function customAvailabilityForClient(
  env: CompoundEnv,
  userId: string,
): Promise<CustomAvailability> {
  const connection = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
    .bind(userId)
    .first<{ coach_id: string }>();
  if (!connection) return { available: false, reason: "requires_coach" };
  const hasTemplate = await coachHasActiveCustomTemplate(env, connection.coach_id);
  return hasTemplate
    ? { available: true, reason: null }
    : { available: false, reason: "no_coach_template" };
}

/** Boolean convenience wrapper — the guard form used by the API gates. */
export async function customAvailableForClient(
  env: CompoundEnv,
  userId: string,
): Promise<boolean> {
  return (await customAvailabilityForClient(env, userId)).available;
}
