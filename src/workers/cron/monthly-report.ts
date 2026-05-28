/**
 * 1st of the month, 07:00 UTC — assemble + send monthly family reports.
 *
 * For each eligible user (onboarded + active sub + email_monthly_report_enabled):
 *   1. Build the structured report (lib/reports/monthly.ts)
 *   2. Persist JSON to R2 at reports/{userId}/{YYYY-MM}.json
 *   3. Enqueue the rendered email via compound-email-queue
 *   4. Log to notification_log
 *
 * Idempotent: if today's R2 object already exists for the user, skip.
 */

import type { D1Database, Queue, Ai, R2Bucket } from "@cloudflare/workers-types";
import { assembleMonthlyReport, priorMonthRange, reportKey } from "@/lib/reports/monthly";
import { signUnsubToken } from "@/lib/unsub-token";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.monthly-report" });

interface MonthlyReportEnv {
  DB_CORE:     D1Database;
  DB_LEDGER:   D1Database;
  DB_SESSIONS: D1Database;
  AI:          Ai;
  R2:          R2Bucket;
  EMAIL_QUEUE: Queue<unknown>;
}

const BATCH = 200;

export async function runMonthlyReportCron(env: MonthlyReportEnv): Promise<void> {
  const { key: monthKey } = priorMonthRange();

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name,
              COALESCE(np.email_monthly_report_enabled, 1) AS enabled
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       JOIN subscriptions s ON s.user_id = p.id
       WHERE p.onboarding_completed_at IS NOT NULL
         AND s.status IN ('active','trialing')
       LIMIT ?`,
    )
    .bind(BATCH)
    .all<{ user_id: string; full_name: string | null; enabled: number }>();

  let sent = 0;
  for (const u of results ?? []) {
    try {
      const objKey = reportKey(u.user_id, monthKey);

      // Idempotency: if the R2 object already exists, skip the rebuild + send.
      const existing = await env.R2.head(objKey).catch(() => null);
      if (existing) continue;

      const report = await assembleMonthlyReport(u.user_id, env);
      if (!report) continue;

      await env.R2.put(objKey, JSON.stringify(report), {
        httpMetadata: { contentType: "application/json" },
      });

      if (!u.enabled) continue;

      const firstName  = (u.full_name?.split(" ")[0] ?? "there").trim() || "there";
      const unsubToken = await signUnsubToken(u.user_id, "monthly_report");

      await env.EMAIL_QUEUE.send({
        type:     "monthly_report",
        userId:   u.user_id,
        firstName,
        report,
        unsubToken,
        subject:  `${report.label} — your Compound month in numbers`,
      });

      await env.DB_CORE
        .prepare(
          `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
           VALUES (?, ?, 'monthly_report', ?, ?)`,
        )
        .bind(crypto.randomUUID(), u.user_id, new Date().toISOString(), `Monthly report: ${report.label}`)
        .run();

      sent++;
    } catch (err) {
      log.error("user_failed", { userId: u.user_id, err });
    }
  }
  log.info("sent", { count: sent, monthKey });
}
