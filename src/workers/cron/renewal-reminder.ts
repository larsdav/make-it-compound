/**
 * Annual-renewal reminder email.
 *
 * Terms §10b (automatic-renewal-law compliance — Cal. Bus. & Prof. Code
 * §17602, N.Y. Gen. Bus. Law §527-a, and similar) promises annual
 * subscribers a renewal reminder 15–45 days before each automatic renewal,
 * identifying the subscription, the renewal date and amount, and how to
 * cancel. This cron is the implementation: it targets active annual
 * subscriptions renewing exactly 30 days out (inside the promised window)
 * and sends one reminder per renewal period.
 *
 * Runs daily from the 09:00 UTC dispatcher. Same exact-date-window +
 * notification_log dedup pattern as trial-emails/winback — the dedup key
 * embeds the period-end date so each year's renewal gets its own reminder.
 * Monthly plans are excluded by design (Terms: receipts carry the cancel
 * link instead). Scheduled-cancel and paused subscriptions are skipped —
 * they won't renew.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { PRICE_ANNUAL_USD, PRICE_PLUS_ANNUAL_USD } from "@/app/(main)/_home/pricing-constants";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.renewal-reminder" });

interface RenewalReminderEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

const REMIND_DAYS_BEFORE = 30;
const PAGE = 500;

interface Candidate {
  user_id:                string;
  full_name:              string | null;
  current_period_ends_at: string;
  plan_tier:              string;
}

/**
 * Renewal amount for the ARL disclosure, by feature tier. `plan_tier` is
 * ORTHOGONAL to `plan` (the billing cycle) — a Compound Plus annual sub renews
 * at PRICE_PLUS_ANNUAL_USD ($169), a Base annual at PRICE_ANNUAL_USD ($99). The
 * disclosure law (Cal. Bus. & Prof. Code §17602) requires the amount that will
 * ACTUALLY be charged, so the notice must track the subscriber's tier rather
 * than a single catalog constant (a hardcoded $99 understated every Plus annual
 * renewal by $70). `plan_tier` is NOT NULL DEFAULT 'base', so anything other
 * than 'plus' maps to the Base price.
 */
export function renewalAmountUsd(planTier: string | null | undefined): number {
  return planTier === "plus" ? PRICE_PLUS_ANNUAL_USD : PRICE_ANNUAL_USD;
}

export async function runRenewalReminderCron(env: RenewalReminderEnv): Promise<void> {
  const target = new Date();
  target.setUTCDate(target.getUTCDate() + REMIND_DAYS_BEFORE);
  const yyyy_mm_dd = target.toISOString().slice(0, 10);

  let cursor = "";
  let sent = 0;
  for (;;) {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT s.user_id, p.full_name, s.current_period_ends_at, s.plan_tier
         FROM subscriptions s
         JOIN profiles p ON p.id = s.user_id
         WHERE s.plan = 'annual'
           AND s.status = 'active'
           AND s.cancel_at_period_end = 0
           AND s.billing_subscription_ref IS NOT NULL
           AND s.current_period_ends_at LIKE ?
           AND p.deletion_scheduled_at IS NULL
           AND s.user_id > ?
         ORDER BY s.user_id
         LIMIT ?`,
      )
      .bind(`${yyyy_mm_dd}%`, cursor, PAGE)
      .all<Candidate>();
    const candidates = results ?? [];
    if (candidates.length === 0) break;

    for (const c of candidates) {
      try {
        const periodKey = c.current_period_ends_at.slice(0, 10);
        const dedup = await env.DB_CORE
          .prepare(
            `SELECT 1 AS hit FROM notification_log
             WHERE user_id = ? AND notification_type = 'reengagement'
               AND email_subject LIKE ?
             LIMIT 1`,
          )
          .bind(c.user_id, `renewal:${periodKey}:%`)
          .first<{ hit: number }>();
        if (dedup) continue;

        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";
        await env.EMAIL_QUEUE.send({
          type:       "renewal_reminder",
          userId:     c.user_id,
          firstName,
          renewsAt:   c.current_period_ends_at,
          amountUsd:  renewalAmountUsd(c.plan_tier),
        });

        await env.DB_CORE
          .prepare(
            `INSERT INTO notification_log
               (id, user_id, notification_type, sent_at, email_subject)
             VALUES (?, ?, 'reengagement', ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            c.user_id,
            new Date().toISOString(),
            `renewal:${periodKey}:annual-reminder`,
          )
          .run();
        sent++;
      } catch (err) {
        log.error("user_failed", { userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  if (sent > 0) log.info("renewal_reminders_sent", { sent });
}
