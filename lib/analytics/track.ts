/**
 * Cloudflare Analytics Engine event tracker.
 *
 * Why this exists: D1 is great for relational data, terrible for
 * high-cardinality time-series events. Analytics Engine is the opposite —
 * cheap appends, fast aggregations across blobs/doubles/indexes. We use
 * it for product analytics (funnel, dismissals, conversion events).
 *
 * PRIVACY: never include email, name, IP, merchant strings, transaction
 * descriptions, or anything that could be reversed to a person. UserId is
 * a UUID and acceptable. Metadata may contain category names but not
 * dollar amounts that uniquely identify a user.
 */

import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";

export type CompoundEvent =
  // Onboarding / activation funnel
  | "onboarding_started"
  | "onboarding_step_completed"
  | "onboarding_plaid_connected"
  | "onboarding_budget_created"
  | "onboarding_completed"
  | "onboarding_skipped"
  // Core app
  | "plaid_connected"
  | "plaid_reconnected"
  | "plaid_connection_failed"
  | "plaid_item_removed"
  | "budget_viewed"
  | "budget_category_edited"
  | "transaction_categorized"
  | "transaction_categorized_ai"
  | "goal_created"
  | "goal_completed"
  // Existing-user budget-method migration (welcome-back interstitial)
  | "budget_method_migration_initialized"
  | "budget_method_migration_completed"
  // Ask Compound (never include the question text — userId only)
  | "ask_off_topic"
  // Coach platform
  | "coach_directory_viewed"
  | "coach_intro_booked"
  | "coach_connected"
  | "coach_applied"
  | "coach_approved"
  | "coach_client_invited"
  | "coach_client_invitation_accepted"
  | "coach_session_note_created"
  | "coach_client_dashboard_viewed"
  // Sharing / engagement
  | "share_link_created"
  | "share_link_viewed"
  | "health_score_viewed"
  | "win_banner_dismissed"
  | "insight_dismissed"
  // Billing
  | "trial_started"
  | "subscription_started"
  | "subscription_upgraded"
  | "subscription_downgraded"
  | "subscription_cancelled"
  | "subscription_cancel_requested"
  | "subscription_paused"
  | "subscription_resumed"
  | "subscription_payment_failed"
  | "annual_plan_selected"
  | "monthly_plan_selected"
  // Auth
  | "magic_link_sent"
  | "login_completed"
  | "logout"
  // Reports / email
  | "report_viewed"
  | "nudge_email_opened"
  | "nudge_unsubscribed";

export interface TrackOptions {
  /** Omit for anonymous events (public pages). */
  userId?:   string;
  /** For coach-funnel events. */
  coachId?:  string;
  /** Extra string dimensions. Stored as a JSON blob — keep small. */
  metadata?: Record<string, string>;
  /** Numeric value (cents, count, score, etc.). Defaults to 1. */
  value?:    number;
  /**
   * Billing plan tier for subscription events ("monthly" | "annual" |
   * "starter" | "growth" | "pro"). Written as blob5 — APPENDED after the
   * metadata blob so existing dashboard queries on blob1–blob4 keep working.
   */
  planTier?: string;
}

/**
 * Fire-and-forget event write. Analytics Engine's writeDataPoint is
 * synchronous and non-blocking — never await this, and never throw
 * from the caller if the binding is missing.
 */
export function track(
  env:   { ANALYTICS?: AnalyticsEngineDataset },
  event: CompoundEvent,
  opts:  TrackOptions = {},
): void {
  if (!env.ANALYTICS) return;
  try {
    env.ANALYTICS.writeDataPoint({
      blobs: [
        event,
        opts.userId  ?? "anonymous",
        opts.coachId ?? "",
        JSON.stringify(opts.metadata ?? {}),
        opts.planTier ?? "",
      ],
      doubles: [opts.value ?? 1],
      indexes: [opts.userId ?? "anonymous"],
    });
  } catch {
    // Never let an analytics write break a real request.
  }
}
