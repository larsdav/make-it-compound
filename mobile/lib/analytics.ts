/**
 * Product analytics for the mobile app — posts to POST /api/analytics/event,
 * which validates against the server's client-emittable allowlist and writes
 * to Analytics Engine with `surface: "mobile"`.
 *
 * Contract (mirrors lib/analytics/track.ts on the server):
 *   • Fire-and-forget — NEVER await trackEvent; a failed analytics write
 *     must never affect UX, so all errors are swallowed (not even Sentry).
 *   • No PII in metadata — no email/name/merchant strings/amounts.
 */

import { api } from "./api";

/** Client-emittable subset of CompoundEvent — must stay within the
 *  CLIENT_EVENTS allowlist in app/api/analytics/event/route.ts. */
export type MobileEvent =
  | "onboarding_started"
  | "onboarding_step_completed"
  | "onboarding_skipped"
  | "budget_viewed"
  | "budget_category_edited"
  | "transaction_categorized"
  | "coach_directory_viewed"
  | "coach_intro_booked"
  | "report_viewed"
  | "insight_dismissed"
  // Progress screen view (growth) — already in the server's CLIENT_EVENTS
  // allowlist (app/api/analytics/event/route.ts); registered here so the
  // mobile Progress screen can emit it too.
  | "health_score_viewed"
  // App lifecycle (Gap 12) — metadata: cold_start / minutes_since_background
  // / notification_type / screen / from_tab / to_tab.
  | "app_opened"
  | "app_foregrounded"
  | "push_notification_received"
  | "push_notification_tapped"
  | "dashboard_tab_switched"
  // Store-review prompt attempt (lib/store-review.ts) — metadata: trigger.
  // PENDING server-side: CLIENT_EVENTS in app/api/analytics/event/route.ts
  // does not list it yet, so the POST 400s and the event is dropped
  // (harmlessly — trackEvent swallows) until that allowlist gains it.
  | "review_prompted";

export function trackEvent(
  event: MobileEvent,
  metadata?: Record<string, string>,
  value?: number,
): void {
  void api.analytics.event(event, metadata, value).catch(() => {
    // Analytics is best-effort — drop silently.
  });
}
