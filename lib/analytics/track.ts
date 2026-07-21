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
  // HSA vault (Plus; value = amount_cents where set)
  | "hsa_expense_tagged"
  | "hsa_expense_reimbursed"
  | "hsa_expense_deleted"
  | "hsa_packet_exported"
  // FIRE plan (/app/plan, Plus). plan_whatif_used is client-emitted
  // (metadata.lever names the toggle) — the Phase-C go/no-go metric.
  | "plan_viewed"
  | "plan_whatif_used"
  | "plan_settings_updated"
  // Existing-user budget-method migration (welcome-back interstitial)
  | "budget_method_migration_initialized"
  | "budget_method_migration_completed"
  // Ask Compound (never include the question text — userId only)
  | "ask_off_topic"
  // Coach platform
  | "coach_directory_viewed"
  | "coach_directory_contextual_nudge"
  | "coach_intro_booked"
  | "coach_connected"
  | "coach_applied"
  | "coach_approved"
  | "coach_client_invited"
  | "coach_client_invitation_accepted"
  | "coach_session_note_created"
  | "coach_client_dashboard_viewed"
  // Sponsored client seats (2026-06-12 repricing)
  | "coach_seat_sponsored"
  | "coach_seat_revoked"
  | "coach_seats_lapsed"
  // Coach payments (invoicing — v1 track-only)
  | "coach_invoice_issued"
  | "coach_invoice_paid"
  | "coach_invoice_voided"
  // Sharing / engagement
  | "share_link_created"
  | "share_link_viewed"
  // Compound Wrapped public share link (growth WS-14 follow-on) — created/
  // revoked fire at the shared seam (lib/mutations/wrapped-share.ts, both
  // clients); viewed is anonymous from the public /wrapped/share/[token]
  // page (metadata.year only — the snapshot itself is whitelisted).
  | "wrapped_share_created"
  | "wrapped_share_revoked"
  | "wrapped_share_viewed"
  | "health_score_viewed"
  | "win_banner_dismissed"
  | "insight_dismissed"
  // Member story submitted for homepage social proof (growth WS-11) — fired
  // by both the Server Action and the REST mirror.
  | "testimonial_submitted"
  // Referral program (growth WS-9): anonymous landing hit (/r/[code],
  // metadata.code), pending referral stamped at referee first profile
  // creation (userId = referrer), reward granted on first paid charge.
  | "referral_link_visited"
  | "referral_created"
  | "referral_rewarded"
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
  | "subscription_reactivated"
  | "annual_plan_selected"
  | "monthly_plan_selected"
  // Auth
  | "magic_link_sent"
  | "login_completed"
  | "logout"
  // First-touch marketing attribution, stamped once at first profile creation
  // (lib/auth/post-login.ts). Metadata = sanitized source/medium/campaign +
  // referrer HOST + the self-reported hdyhau answer — never a full URL.
  | "signup_attributed"
  // Reports / email
  | "report_viewed"
  | "nudge_email_opened"
  | "nudge_unsubscribed"
  // Marketing newsletter capture (public /api/subscribe — anonymous, no PII;
  // metadata carries audience + signup source only, never the email)
  | "newsletter_subscribed"
  // Mobile app lifecycle (Gap 12) — client-emitted via POST
  // /api/analytics/event (stamps surface:"mobile"). Metadata carries
  // cold_start / minutes_since_background / notification_type / from_tab /
  // to_tab / method — never PII.
  | "app_opened"
  | "app_foregrounded"
  | "push_notification_received"
  | "push_notification_tapped"
  | "dashboard_tab_switched"
  // Native store-review prompt shown (mobile/lib/store-review.ts; metadata
  // carries the trigger name, e.g. goal_completed — never PII)
  | "review_prompted"
  // ── Method-aware product events ──────────────────────────────────────────
  // Defined with Zod payload schemas in lib/analytics/events.ts — fire these
  // through trackEvent() there, never through track() directly, so every
  // payload is validated and mapped consistently.
  | MethodAwareEvent;

/** Budget-method / household / AI product-intelligence events (Gap 4).
 *  Payload schemas + the typed emitter live in lib/analytics/events.ts. */
export type MethodAwareEvent =
  // Onboarding funnel (per budget method)
  | "onboarding.method_picker_viewed"
  | "onboarding.method_selected"
  | "onboarding.step_completed"
  | "onboarding.abandoned"
  | "onboarding.nudge_sent"
  | "onboarding.completed"
  // Method change + restore (Sprint 5)
  | "method.changed"
  | "method.restore_offered"
  | "method.restored"
  | "method.restore_declined"
  // Household
  | "household.invite_sent"
  | "household.invite_accepted"
  | "household.invite_expired"
  | "household.invite_reminder_sent"
  | "household.partner_removed"
  | "household.partner_left"
  // Coach-client
  | "coach.client_method_changed"
  | "coach.session_prep_generated"
  | "coach.nudge_sent"
  // Plan Ahead sinking funds
  | "sinking_fund.created"
  | "sinking_fund.milestone_reached"
  // Zero-based
  | "zero_based.category_added"
  | "zero_based.transaction_categorized"
  | "zero_based.uncategorized_cleared"
  // Envelope (Sprint 7)
  | "envelope.envelope_added"
  | "envelope.transaction_categorized"
  | "envelope.month_rolled"
  // Bucket → goal/debt links (envelope + zero-based, migration 0099)
  | "bucket_link.created"
  | "bucket_link.removed"
  | "bucket_link.applied"
  | "bucket_link.reversed"
  // 50/30/20
  | "fifty_thirty_twenty.preset_selected"
  | "fifty_thirty_twenty.bucket_over_target"
  // Custom method (Sprint 4)
  | "custom.template_created"
  | "custom.template_updated"
  | "custom.client_override_applied"
  // Pay Yourself First (Sprint 6)
  | "pyf.target_set"
  | "pyf.savings_transfer_detected"
  | "pyf.transaction_flagged"
  | "pyf.over_available"
  | "pyf.method_upgraded"
  // AI summaries (method-aware, Sprint 3)
  | "ai.spending_summary_generated"
  | "ai.anomaly_detected"
  | "ai.re_engagement_sent"
  // Dashboard engagement
  | "dashboard.viewed"
  | "dashboard.transaction_reassigned"
  // Ledger-category → bucket links (single-dropdown unification, migration 0098)
  | "method.category_link_created"
  | "method.category_link_removed"
  // Existing-user migration
  | "migration.interstitial_shown"
  | "migration.completed"
  | "migration.abandoned";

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
