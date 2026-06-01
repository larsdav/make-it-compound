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

import type { D1Database, Queue, Ai, R2Bucket, KVNamespace } from "@cloudflare/workers-types";
import { assembleMonthlyReport, priorMonthRange, reportKey } from "@/lib/reports/monthly";
import { signUnsubToken } from "@/lib/unsub-token";
import { readCursor, writeCursor } from "./cursor";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.monthly-report" });

interface MonthlyReportEnv {
  DB_CORE:     D1Database;
  DB_LEDGER:   D1Database;
  DB_SESSIONS: D1Database;
  DB_NOTIFS:   D1Database;
  AI:          Ai;
  R2:          R2Bucket;
  EMAIL_QUEUE: Queue<unknown>;
  /** Optional — drives cross-run pagination past the BATCH cap. */
  KV_CACHE?:   KVNamespace;
}

const BATCH = 200;
/** Activity window — AI narrative is only generated for users who opened the
 *  app within this many days. Inactive users still get the report with
 *  deterministic copy. */
const ACTIVE_WINDOW_DAYS = 30;

/** True if any non-revoked session for the user touched the app within
 *  ACTIVE_WINDOW_DAYS. Reads active_sessions.last_active_at (middleware-
 *  stamped). Indexed point lookup via idx_active_sessions_user. */
async function isRecentlyActive(userId: string, env: MonthlyReportEnv): Promise<boolean> {
  const cutoff = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000).toISOString();
  const row = await env.DB_CORE
    .prepare(
      `SELECT 1 FROM active_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND last_active_at >= ?
       LIMIT 1`,
    )
    .bind(userId, cutoff)
    .first<{ 1: number }>();
  return row !== null;
}

export async function runMonthlyReportCron(env: MonthlyReportEnv): Promise<void> {
  const { key: monthKey } = priorMonthRange();

  // Cursor-paginate by user_id so successive monthly runs cover every
  // eligible user instead of re-processing the same first page. The R2
  // idempotency check below also guards against double-send across wraps.
  const cursor = await readCursor(env.KV_CACHE, "monthly_report");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name,
              COALESCE(np.email_monthly_report_enabled, 1) AS enabled,
              COALESCE(np.inapp_monthly_report_enabled, 1) AS inapp_enabled
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       JOIN subscriptions s ON s.user_id = p.id
       WHERE p.onboarding_completed_at IS NOT NULL
         AND s.status IN ('active','trialing')
         AND p.id > ?
       ORDER BY p.id
       LIMIT ?`,
    )
    .bind(cursor, BATCH)
    .all<{ user_id: string; full_name: string | null; enabled: number; inapp_enabled: number }>();

  const page = results ?? [];
  await writeCursor(env.KV_CACHE, "monthly_report", page[page.length - 1]?.user_id ?? null, page.length === BATCH);

  let sent = 0;
  for (const u of page) {
    try {
      const objKey = reportKey(u.user_id, monthKey);

      // Idempotency: if the R2 object already exists, skip the rebuild + send.
      const existing = await env.R2.head(objKey).catch(() => null);
      if (existing) continue;

      const active = await isRecentlyActive(u.user_id, env);
      const report = await assembleMonthlyReport(u.user_id, env, active);
      if (!report) continue;

      await env.R2.put(objKey, JSON.stringify(report), {
        httpMetadata: { contentType: "application/json" },
      });

      // Drop an in-app bell notification ("Your <Month> report is ready").
      // Independent of the email opt-out above — a user who muted the email
      // may still want the bell, and vice-versa. Gated by its own pref column
      // (inapp_monthly_report_enabled) and deduped by a deterministic
      // (user, month) id + INSERT OR IGNORE, mirroring the bill-reminder
      // fanout. Written directly to DB_NOTIFS (not via notify(), which can't
      // resolve the worker env from this cron context).
      if (u.inapp_enabled) {
        await env.DB_NOTIFS
          .prepare(
            `INSERT OR IGNORE INTO notifications
               (id, user_id, type, title, body, action_url, metadata)
             VALUES (?, ?, 'monthly_report', ?, ?, '/app/reports', ?)`,
          )
          .bind(
            `monthly_report_${u.user_id}_${monthKey}`,
            u.user_id,
            `Your ${report.label} report is ready`,
            "Your month in numbers is in — see where it all went.",
            JSON.stringify({ month: monthKey, label: report.label }),
          )
          .run();
      }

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
