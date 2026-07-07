/**
 * notification_preferences — single source of truth for every notification
 * channel (bell, transactional-ish alert emails, marketing tags).
 *
 * This helper is the read side of that table. It is intentionally
 * binding-first (takes a `D1Database` rather than reaching for
 * getCloudflareContext) so it works identically in:
 *   • the main Next.js worker  — pass env.DB_CORE from getEnvAsync()
 *   • the consumer/cron worker — pass the env.DB_CORE injected into the handler
 *
 * Opt-out model: when a user has no prefs row yet, every channel defaults to
 * ENABLED. Gating is fail-open — a read error returns the all-enabled
 * defaults so a transient D1 blip never silently suppresses an alert the user
 * actually wants. Only an explicit `0` in the row mutes a channel.
 *
 * Channels that are required to operate the account (magic link, billing,
 * security) are NOT represented here — they always send and have no column.
 */

import type { D1Database } from "@cloudflare/workers-types";
import type { NotificationType } from "@/lib/types/db";

export interface NotificationPrefsRow {
  nudgesEnabled:               boolean;
  nudgeFrequency:              "weekly" | "biweekly" | "off";
  preferredDay:                string;
  emailWinsEnabled:            boolean;
  emailMonthlyReportEnabled:   boolean;
  inappPlaidEnabled:           boolean;
  inappAnomalyEnabled:         boolean;
  emailAnomalyEnabled:         boolean;
  emailReauthEnabled:          boolean;
  emailBillRemindersEnabled:   boolean;
  inappMonthlyReportEnabled:   boolean;
  newsletterEnabled:           boolean;
  productUpdatesEnabled:       boolean;
  /** Master toggle for the budget-threshold bell + push (migration 0076). */
  inappBudgetAlertsEnabled:    boolean;
  /** Warning-tier %, 50–100. 100 = over-budget only, no early warning. */
  budgetAlertThresholdPct:     number;
  /** Sunday money-story digest, bell + push (migration 0101). */
  weeklyDigestEnabled:         boolean;
  /** Daily Safe-to-Spend summary, bell + push (migration 0110). */
  dailySummaryEnabled:         boolean;
  /** Milestone celebrations — goal completed/halfway, debt paid off,
   *  net-worth ladder rungs (migration 0120). */
  milestonesEnabled:           boolean;
}

/** All channels enabled — used as the fallback for a missing row or a read error. */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefsRow = {
  nudgesEnabled:             true,
  nudgeFrequency:            "weekly",
  preferredDay:              "wednesday",
  emailWinsEnabled:          true,
  emailMonthlyReportEnabled: true,
  inappPlaidEnabled:         true,
  inappAnomalyEnabled:       true,
  emailAnomalyEnabled:       true,
  emailReauthEnabled:        true,
  emailBillRemindersEnabled: true,
  inappMonthlyReportEnabled: true,
  newsletterEnabled:         true,
  productUpdatesEnabled:     true,
  inappBudgetAlertsEnabled:  true,
  budgetAlertThresholdPct:   90,
  weeklyDigestEnabled:       true,
  dailySummaryEnabled:       true,
  milestonesEnabled:         true,
};

interface RawPrefsRow {
  nudges_enabled:               number;
  nudge_frequency:              string;
  preferred_day:                string;
  email_wins_enabled:           number;
  email_monthly_report_enabled: number;
  inapp_plaid_enabled:          number;
  inapp_anomaly_enabled:        number;
  email_anomaly_enabled:        number;
  email_reauth_enabled:         number;
  email_bill_reminders_enabled: number;
  inapp_monthly_report_enabled: number;
  newsletter_enabled:           number;
  product_updates_enabled:      number;
  inapp_budget_alerts_enabled:  number;
  budget_alert_threshold_pct:   number;
  weekly_digest_enabled:        number;
  daily_summary_enabled:        number;
  milestones_enabled:           number;
}

const SELECT_COLS =
  `nudges_enabled, nudge_frequency, preferred_day,
   email_wins_enabled, email_monthly_report_enabled,
   inapp_plaid_enabled, inapp_anomaly_enabled,
   email_anomaly_enabled, email_reauth_enabled, email_bill_reminders_enabled,
   inapp_monthly_report_enabled,
   newsletter_enabled, product_updates_enabled,
   inapp_budget_alerts_enabled, budget_alert_threshold_pct,
   weekly_digest_enabled, daily_summary_enabled, milestones_enabled`;

function hydrate(r: RawPrefsRow): NotificationPrefsRow {
  return {
    nudgesEnabled:             !!r.nudges_enabled,
    nudgeFrequency:            (r.nudge_frequency as NotificationPrefsRow["nudgeFrequency"]) ?? "weekly",
    preferredDay:              r.preferred_day ?? "wednesday",
    emailWinsEnabled:          !!r.email_wins_enabled,
    emailMonthlyReportEnabled: !!r.email_monthly_report_enabled,
    inappPlaidEnabled:         !!r.inapp_plaid_enabled,
    inappAnomalyEnabled:       !!r.inapp_anomaly_enabled,
    emailAnomalyEnabled:       !!r.email_anomaly_enabled,
    emailReauthEnabled:        !!r.email_reauth_enabled,
    emailBillRemindersEnabled: !!r.email_bill_reminders_enabled,
    inappMonthlyReportEnabled: !!r.inapp_monthly_report_enabled,
    newsletterEnabled:         !!r.newsletter_enabled,
    productUpdatesEnabled:     !!r.product_updates_enabled,
    inappBudgetAlertsEnabled:  !!r.inapp_budget_alerts_enabled,
    // Clamp to the valid 50–100 window; fall back to the 90 default on a
    // null/garbage value so the detector never divides by a nonsense threshold.
    budgetAlertThresholdPct:   clampThresholdPct(r.budget_alert_threshold_pct),
    weeklyDigestEnabled:       !!r.weekly_digest_enabled,
    dailySummaryEnabled:       !!r.daily_summary_enabled,
    milestonesEnabled:         !!r.milestones_enabled,
  };
}

/** Clamp a raw threshold % into [50,100], defaulting to 90 when out of range. */
export function clampThresholdPct(raw: number | null | undefined): number {
  if (raw == null || !Number.isFinite(raw)) return 90;
  if (raw < 50 || raw > 100) return 90;
  return Math.round(raw);
}

/**
 * Read a user's notification preferences. Returns the all-enabled defaults
 * when no row exists or on any read error (fail-open — never silently mute).
 */
export async function getNotificationPrefs(
  db: D1Database,
  userId: string,
): Promise<NotificationPrefsRow> {
  try {
    const row = await db
      .prepare(`SELECT ${SELECT_COLS} FROM notification_preferences WHERE user_id = ? LIMIT 1`)
      .bind(userId)
      .first<RawPrefsRow>();
    return row ? hydrate(row) : { ...DEFAULT_NOTIFICATION_PREFS };
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
}

/**
 * Maps an in-app NotificationType to the prefs column that gates it. Returns
 * a predicate selecting the boolean from a prefs row, or null when the type
 * is always-on (never gated — e.g. security `unusual_activity`, lifecycle
 * `system`, billing). Keeping the always-on cases explicit means a NEW
 * NotificationType that forgets to add a mapping defaults to "send" rather
 * than being silently suppressed.
 */
export function gateForNotificationType(
  type: NotificationType,
): ((p: NotificationPrefsRow) => boolean) | null {
  switch (type) {
    case "plaid_reauth_required":
    case "plaid_sync_failed":
    case "plaid_connected":
    // New recurring charge spotted by Plaid — Plaid-sourced, so gate it on
    // the same in-app Plaid toggle rather than adding a new pref column.
    case "recurring_detected":
      return (p) => p.inappPlaidEnabled;
    case "spending_anomaly":
      return (p) => p.inappAnomalyEnabled;
    case "monthly_report":
      return (p) => p.inappMonthlyReportEnabled;
    // Budget-threshold alerts share one master toggle. The warning-vs-over
    // distinction and the configurable % live in the detector, not the gate.
    case "budget_threshold_warning":
    case "budget_threshold_over":
      return (p) => p.inappBudgetAlertsEnabled;
    // Milestone celebrations (WS-4) — one master toggle covers goal
    // completed/halfway, debt paid off, and net-worth ladder crossings.
    case "goal_completed":
    case "goal_halfway":
    case "debt_paid_off":
    case "net_worth_milestone":
      return (p) => p.milestonesEnabled;
    // Always-on — required to operate the account or a security signal the
    // user can't opt out of:
    case "unusual_activity":
    case "data_export_ready":
    case "account_deletion_scheduled":
    case "account_deletion_cancelled":
    case "coach_connected":
    case "coach_disconnected":
    // A direct message from your coach (or client) is a relationship signal,
    // not a mutable alert category — always-on, like coach_connected.
    case "coach_message":
    // An invoice from your coach is money owed — a billing signal like the
    // subscription_* types below (and its email twin, sendCoachInvoiceEmail,
    // is ungated too). Explicit so the default-case fallback isn't what keeps
    // it delivering.
    case "coach_invoice":
    case "subscription_payment_failed":
    case "subscription_trial_ending":
    // Auto-cancel+refund of a redundant personal sub when the coach plan takes
    // over — a billing action the user must always be told about (money moved).
    case "subscription_superseded":
    case "system":
      return null;
    default:
      return null;
  }
}
