/**
 * Subscription domain schemas.
 *
 * Mirrors the public.subscriptions table. Used by:
 *   • Stripe webhook handler (validates the row before write)
 *   • Middleware (reads status to gate /app/*)
 *   • Settings UI (displays current plan + trial countdown)
 */

import { z } from "zod";
import { uuid, isoTimestamp } from "@/schemas/primitives";

// ── Enums (mirror the SQL types) ──────────────────────────────────────────────

export const subscriptionPlanSchema = z.enum([
  "legacy_free",
  "free_trial",
  "monthly",
  "annual",
]);

export const subscriptionStatusSchema = z.enum([
  "trialing",
  "active",
  "past_due",
  "cancelled",
  "paused",
]);

/** Statuses that grant access to /app/*. */
export const ACCESS_GRANTING_STATUSES = ["trialing", "active"] as const;
export type AccessGrantingStatus = typeof ACCESS_GRANTING_STATUSES[number];

export function canAccessApp(status: z.infer<typeof subscriptionStatusSchema>): boolean {
  return (ACCESS_GRANTING_STATUSES as readonly string[]).includes(status);
}

// ── Record ────────────────────────────────────────────────────────────────────

export const subscriptionSchema = z.object({
  id:                     uuid,
  user_id:                uuid,
  stripe_customer_id:     z.string().nullable(),
  stripe_subscription_id: z.string().nullable(),
  plan:                   subscriptionPlanSchema,
  status:                 subscriptionStatusSchema,
  trial_ends_at:          isoTimestamp.nullable(),
  current_period_ends_at: isoTimestamp.nullable(),
  cancelled_at:           isoTimestamp.nullable(),
  created_at:             isoTimestamp,
  updated_at:             isoTimestamp,
});

export type SubscriptionRecord = z.infer<typeof subscriptionSchema>;

// ── Trial constants ───────────────────────────────────────────────────────────

export const TRIAL_DAYS                = 14;
export const TRIAL_REMINDER_DAYS_BEFORE = 3;
