/**
 * GET    /api/notifications/preferences — read the caller's prefs (creates
 *                                          a default row if none exists).
 * PATCH  /api/notifications/preferences — update one or more fields.
 *
 * `notification_preferences` is the canonical source for EVERY notification
 * channel — email cadence, in-app bell categories, alert emails, and the
 * Resend-mirror marketing flags. The unsubscribe links in transactional
 * emails write to the same row via /api/notifications/unsubscribe and
 * /unsubscribe.
 *
 * Newsletter + product_updates also live in Resend's marketing layer;
 * toggling them here fires a best-effort Resend topic sync (see
 * lib/marketing/audience.ts) in addition to persisting locally, so an in-app
 * unsubscribe actually stops the mail.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";
import { setMarketingSubscription } from "@/lib/marketing/audience";
import { clampThresholdPct } from "@/lib/notification-prefs";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.notification-preferences" });

interface PrefsRow {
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

const DEFAULTS: PrefsRow = {
  nudges_enabled:               1,
  nudge_frequency:              "weekly",
  preferred_day:                "wednesday",
  email_wins_enabled:           1,
  email_monthly_report_enabled: 1,
  inapp_plaid_enabled:          1,
  inapp_anomaly_enabled:        1,
  email_anomaly_enabled:        1,
  email_reauth_enabled:         1,
  email_bill_reminders_enabled: 1,
  inapp_monthly_report_enabled: 1,
  newsletter_enabled:           1,
  product_updates_enabled:      1,
  inapp_budget_alerts_enabled:  1,
  budget_alert_threshold_pct:   90,
  weekly_digest_enabled:        1,
  daily_summary_enabled:        1,
  milestones_enabled:           1,
};

const SELECT_COLS =
  `nudges_enabled, nudge_frequency, preferred_day,
   email_wins_enabled, email_monthly_report_enabled,
   inapp_plaid_enabled, inapp_anomaly_enabled,
   email_anomaly_enabled, email_reauth_enabled, email_bill_reminders_enabled,
   inapp_monthly_report_enabled,
   newsletter_enabled, product_updates_enabled,
   inapp_budget_alerts_enabled, budget_alert_threshold_pct,
   weekly_digest_enabled, daily_summary_enabled, milestones_enabled`;

function shape(row: PrefsRow) {
  return {
    nudgesEnabled:             !!row.nudges_enabled,
    nudgeFrequency:            row.nudge_frequency as "weekly" | "biweekly" | "off",
    preferredDay:              row.preferred_day,
    emailWinsEnabled:          !!row.email_wins_enabled,
    emailMonthlyReportEnabled: !!row.email_monthly_report_enabled,
    inappPlaidEnabled:         !!row.inapp_plaid_enabled,
    inappAnomalyEnabled:       !!row.inapp_anomaly_enabled,
    emailAnomalyEnabled:       !!row.email_anomaly_enabled,
    emailReauthEnabled:        !!row.email_reauth_enabled,
    emailBillRemindersEnabled: !!row.email_bill_reminders_enabled,
    inappMonthlyReportEnabled: !!row.inapp_monthly_report_enabled,
    newsletterEnabled:         !!row.newsletter_enabled,
    productUpdatesEnabled:     !!row.product_updates_enabled,
    inappBudgetAlertsEnabled:  !!row.inapp_budget_alerts_enabled,
    budgetAlertThresholdPct:   clampThresholdPct(row.budget_alert_threshold_pct ?? 90),
    weeklyDigestEnabled:       !!row.weekly_digest_enabled,
    dailySummaryEnabled:       !!row.daily_summary_enabled,
    milestonesEnabled:         !!row.milestones_enabled,
  };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(`SELECT ${SELECT_COLS} FROM notification_preferences WHERE user_id = ? LIMIT 1`)
    .bind(user.id)
    .first<PrefsRow>();

  return NextResponse.json(shape(row ?? DEFAULTS));
}

const PatchSchema = z.object({
  nudgesEnabled:             z.boolean().optional(),
  nudgeFrequency:            z.enum(["weekly", "biweekly", "off"]).optional(),
  preferredDay:              z.string().regex(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/).optional(),
  emailWinsEnabled:          z.boolean().optional(),
  emailMonthlyReportEnabled: z.boolean().optional(),
  inappPlaidEnabled:         z.boolean().optional(),
  inappAnomalyEnabled:       z.boolean().optional(),
  emailAnomalyEnabled:       z.boolean().optional(),
  emailReauthEnabled:        z.boolean().optional(),
  emailBillRemindersEnabled: z.boolean().optional(),
  inappMonthlyReportEnabled: z.boolean().optional(),
  newsletterEnabled:         z.boolean().optional(),
  productUpdatesEnabled:     z.boolean().optional(),
  inappBudgetAlertsEnabled:  z.boolean().optional(),
  budgetAlertThresholdPct:   z.number().int().min(50).max(100).optional(),
  weeklyDigestEnabled:       z.boolean().optional(),
  dailySummaryEnabled:       z.boolean().optional(),
  milestonesEnabled:         z.boolean().optional(),
}).strict();

// camelCase API field → DB column. Booleans serialize to 0/1; nudgeFrequency
// and preferredDay pass through as strings.
const COLUMN_MAP: Record<string, string> = {
  nudgesEnabled:             "nudges_enabled",
  nudgeFrequency:            "nudge_frequency",
  preferredDay:              "preferred_day",
  emailWinsEnabled:          "email_wins_enabled",
  emailMonthlyReportEnabled: "email_monthly_report_enabled",
  inappPlaidEnabled:         "inapp_plaid_enabled",
  inappAnomalyEnabled:       "inapp_anomaly_enabled",
  emailAnomalyEnabled:       "email_anomaly_enabled",
  emailReauthEnabled:        "email_reauth_enabled",
  emailBillRemindersEnabled: "email_bill_reminders_enabled",
  inappMonthlyReportEnabled: "inapp_monthly_report_enabled",
  newsletterEnabled:         "newsletter_enabled",
  productUpdatesEnabled:     "product_updates_enabled",
  inappBudgetAlertsEnabled:  "inapp_budget_alerts_enabled",
  budgetAlertThresholdPct:   "budget_alert_threshold_pct",
  weeklyDigestEnabled:       "weekly_digest_enabled",
  dailySummaryEnabled:       "daily_summary_enabled",
  milestonesEnabled:         "milestones_enabled",
};

export async function PATCH(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = PatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();

  // Upsert: insert a defaults row if none exists, then apply the patch.
  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_preferences (id, user_id) VALUES (?, ?)
       ON CONFLICT(user_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), user.id)
    .run();

  const sets: string[] = [];
  const vals: Array<string | number> = [];
  for (const [field, col] of Object.entries(COLUMN_MAP)) {
    const v = (body.data as Record<string, unknown>)[field];
    if (v === undefined) continue;
    sets.push(`${col} = ?`);
    vals.push(typeof v === "boolean" ? (v ? 1 : 0) : (v as string));
  }

  if (sets.length > 0) {
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    await env.DB_CORE
      .prepare(`UPDATE notification_preferences SET ${sets.join(", ")} WHERE user_id = ?`)
      .bind(...vals, user.id)
      .run();
    void auditAction({
      userId:       user.id,
      action:       "settings.notification_preferences_updated",
      resourceType: "notification_preferences",
      success:      true,
      metadata:     { fields: Object.keys(COLUMN_MAP).filter((f) => (body.data as Record<string, unknown>)[f] !== undefined) },
    });
  }

  // Best-effort Resend marketing-topic mirror for the marketing channels.
  // Persisted locally above regardless; sync failures only log (never fail the
  // save) and the helper swallows its own errors.
  const d = body.data;
  if (d.newsletterEnabled !== undefined || d.productUpdatesEnabled !== undefined) {
    if (user.email) {
      if (d.newsletterEnabled !== undefined) {
        void setMarketingSubscription(user.email, "newsletter", d.newsletterEnabled).catch((err) =>
          log.warn("resend_newsletter_sync_failed", { err }),
        );
      }
      if (d.productUpdatesEnabled !== undefined) {
        void setMarketingSubscription(user.email, "product_updates", d.productUpdatesEnabled).catch((err) =>
          log.warn("resend_product_updates_sync_failed", { err }),
        );
      }
    }
  }

  const row = await env.DB_CORE
    .prepare(`SELECT ${SELECT_COLS} FROM notification_preferences WHERE user_id = ? LIMIT 1`)
    .bind(user.id)
    .first<PrefsRow>();

  return NextResponse.json(shape(row ?? DEFAULTS));
}
