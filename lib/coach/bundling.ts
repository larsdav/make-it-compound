/**
 * App-bundling detection — does this user's /app/* access come from a
 * coach subscription rather than a consumer subscription?
 *
 * Mirrors the precedence rule in gateForApp (schemas/domain/subscription.ts):
 * a coach_subscriptions row with status active/trialing (and a non-expired
 * trial) grants /app access regardless of the consumer `subscriptions` row.
 *
 * Used by /app/settings to collapse the consumer billing surface — bundled
 * coaches see a "managed in your coach plan" panel and a deep link to
 * /coach/settings/billing instead of the normal Paddle checkout/portal UI.
 */

import { getEnvAsync } from "@/lib/cf-context";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/lib/types/db";
import { COACH_PLAN_DISPLAY } from "@/lib/coach/billing";

export interface AppBundlingState {
  bundled: boolean;
  plan:    CoachSubscriptionPlan | null;
  planLabel: string | null;
  status:  SubscriptionStatus | null;
}

export async function getAppBundlingState(userId: string): Promise<AppBundlingState> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      "SELECT plan, status, trial_ends_at FROM coach_subscriptions WHERE coach_id = ? LIMIT 1",
    )
    .bind(userId)
    .first<{
      plan: CoachSubscriptionPlan;
      status: SubscriptionStatus;
      trial_ends_at: string | null;
    }>();

  if (!row) return { bundled: false, plan: null, planLabel: null, status: null };

  const active = row.status === "active" || row.status === "trialing";
  const trialExpired =
    row.status === "trialing"
    && row.trial_ends_at
    && new Date(row.trial_ends_at).getTime() < Date.now();

  const bundled = active && !trialExpired;
  return {
    bundled,
    plan: row.plan,
    planLabel: bundled ? COACH_PLAN_DISPLAY[row.plan]?.name ?? null : null,
    status: row.status,
  };
}
