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
  | "onboarding_started"
  | "onboarding_plaid_connected"
  | "onboarding_completed"
  | "onboarding_skipped"
  | "plaid_connected"
  | "plaid_connection_failed"
  | "budget_viewed"
  | "goal_created"
  | "goal_completed"
  | "coach_directory_viewed"
  | "coach_intro_booked"
  | "coach_connected"
  | "coach_applied"
  | "share_link_created"
  | "share_link_viewed"
  | "health_score_viewed"
  | "win_banner_dismissed"
  | "insight_dismissed"
  | "annual_plan_selected"
  | "monthly_plan_selected"
  | "subscription_cancelled"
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
      ],
      doubles: [opts.value ?? 1],
      indexes: [opts.userId ?? "anonymous"],
    });
  } catch {
    // Never let an analytics write break a real request.
  }
}
