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
import { assembleMonthlyReport, priorMonthRange, reportKey, reportPdfKey, renderAndStoreReportPdf, monthlyReportSchema, type MonthlyReport } from "@/lib/reports/monthly";
import { requirePrivateR2, r2GetPrivate, r2HeadPrivate } from "@/lib/r2-private";
import type { CompoundEnv } from "@/lib/db/env";
import { signUnsubToken } from "@/lib/unsub-token";
import { getReferralCodeForEmail } from "@/lib/referrals";
import { scanAndEnqueue, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.monthly-report" });

interface MonthlyReportEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  DB_SESSIONS:  D1Database;
  DB_NOTIFS:    D1Database;
  AI:           Ai;
  /** PUBLIC bucket — legacy read-fallback only; reports write to R2_PRIVATE. */
  R2:           R2Bucket;
  /** PRIVATE bucket (compound-private) — where report JSON/PDF land (LIFE-1). */
  R2_PRIVATE?:  R2Bucket;
  EMAIL_QUEUE:  Queue<unknown>;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  // Browser Rendering (REST) — drives the monthly-report PDF. Optional: when
  // unset the PDF step is skipped and the report still delivers as JSON+email.
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?:  string;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
}

/** Producer page size for the eligible-user scan. */
const SCAN_PAGE = 1_000;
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

/**
 * Render + store the monthly-report PDF. Thin wrapper over the shared
 * renderAndStoreReportPdf (lib/reports/monthly.ts) — same helper the PDF route
 * uses for lazy render-on-download. Best-effort; logs (doesn't throw) on miss.
 */
async function renderAndStorePdf(
  report:   MonthlyReport,
  firstName: string,
  monthKey: string,
  userId:   string,
  env:      MonthlyReportEnv,
): Promise<void> {
  const pdf = await renderAndStoreReportPdf(env as unknown as CompoundEnv, report, firstName, userId, monthKey);
  if (!pdf && env.CLOUDFLARE_API_TOKEN) log.error("pdf_render_failed", { userId, monthKey });
}

/** Human label for a YYYY-MM key ("2026-06" → "June 2026"). Must stay
 *  format-identical to priorMonthRange().label — the notification_log
 *  email_subject embeds it ("Monthly report: June 2026") and
 *  emailAlreadyLogged matches on it. */
function monthKeyLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y || 1970, (m || 1) - 1, 1))
    .toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** True if this month's report email was already enqueued for the user. The
 *  notification_log row is written in the same step as the enqueue (see
 *  enqueueReportEmail), so its absence identifies a report whose JSON was
 *  persisted but whose email never went out. Same dedup pattern as
 *  winback/trial-emails. */
async function emailAlreadyLogged(
  userId:   string,
  monthKey: string,
  env:      MonthlyReportEnv,
): Promise<boolean> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'monthly_report'
         AND email_subject = ?
       LIMIT 1`,
    )
    .bind(userId, `Monthly report: ${monthKeyLabel(monthKey)}`)
    .first<{ hit: number }>();
  return !!row;
}

/** Drop the in-app bell notification ("Your <Month> report is ready").
 *  Deduped by a deterministic (user, month) id + INSERT OR IGNORE, so
 *  re-running it (fresh build OR crash recovery) is always safe. Written
 *  directly to DB_NOTIFS (not via notify(), which can't resolve the worker
 *  env from this cron context). */
async function insertReportBell(
  userId:   string,
  monthKey: string,
  report:   MonthlyReport,
  env:      MonthlyReportEnv,
): Promise<void> {
  await env.DB_NOTIFS
    .prepare(
      `INSERT OR IGNORE INTO notifications
         (id, user_id, type, title, body, action_url, metadata)
       VALUES (?, ?, 'monthly_report', ?, ?, '/app/reports', ?)`,
    )
    .bind(
      `monthly_report_${userId}_${monthKey}`,
      userId,
      `Your ${report.label} report is ready`,
      // Lead with the forward-looking safe-to-spend figure when we have it —
      // it's the most actionable line for the month just starting.
      report.safeToSpendCents !== null
        ? `You have about $${Math.round(report.safeToSpendCents / 100).toLocaleString()} safe to spend this month — see your full report.`
        : "Your month in numbers is in — see where it all went.",
      JSON.stringify({ month: monthKey, label: report.label, safeToSpendCents: report.safeToSpendCents }),
    )
    .run();
}

/** Enqueue the report email, then stamp notification_log. The log row doubles
 *  as the send's durable idempotency marker (emailAlreadyLogged reads it on
 *  retry); enqueue-then-log order plus the consumer's Resend Idempotency-Key
 *  (monthly_report:<recipient>:<month>) keeps a crash between the two from
 *  double-sending. */
async function enqueueReportEmail(
  userId:    string,
  firstName: string,
  report:    MonthlyReport,
  monthKey:  string,
  env:       MonthlyReportEnv,
): Promise<void> {
  const unsubToken = await signUnsubToken(userId, "monthly_report");
  // Best-effort referral nudge (give-a-month-get-a-month) — null when the
  // user is ineligible or anything errors, in which case the email renders
  // exactly as before. Never blocks the send.
  const referralCode = await getReferralCodeForEmail(env, userId);

  await env.EMAIL_QUEUE.send({
    type:    "monthly_report",
    userId,
    firstName,
    report,
    month:   monthKey,
    unsubToken,
    subject: `${report.label} — your Compound month in numbers`,
    ...(referralCode ? { referralCode } : {}),
  });

  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
       VALUES (?, ?, 'monthly_report', ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, new Date().toISOString(), `Monthly report: ${report.label}`)
    .run();
}

/**
 * Build + deliver one user's monthly report. Runs in the fanout consumer.
 * Idempotent via the R2 head-check (the report object is the dedup key for
 * the BUILD), so a queue retry never rebuilds. The email has its own marker —
 * the notification_log row — because the R2 put lands BEFORE the enqueue and
 * a crash/eviction between the two must not suppress the email forever (the
 * `existing` branch recovers it). The AI narrative inside
 * assembleMonthlyReport is gated to recently-active users, bounding inference
 * cost as we fan out.
 */
export async function reportOneUser(
  userId:   string,
  monthKey: string,
  env:      MonthlyReportEnv,
): Promise<void> {
  const objKey = reportKey(userId, monthKey);

  const prefs = await env.DB_CORE
    .prepare(
      `SELECT p.full_name,
              COALESCE(np.email_monthly_report_enabled, 1) AS enabled,
              COALESCE(np.inapp_monthly_report_enabled, 1) AS inapp_enabled
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       WHERE p.id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ full_name: string | null; enabled: number; inapp_enabled: number }>();
  const firstName = (prefs?.full_name?.split(" ")[0] ?? "there").trim() || "there";

  // Recently-active = likely to open the PDF → render eagerly. Inactive users
  // are rendered lazily on first download (PDF route), so the bulk of the
  // monthly fan-out fires no Chromium render. Computed once, reused below.
  const active = await isRecentlyActive(userId, env);

  // Idempotency: the JSON object is the dedup key for the BUILD, so a queue
  // retry never rebuilds. The PDF and the email are each tracked separately —
  // a prior run can have written the JSON and then crashed/been evicted before
  // either, so this branch backfills both without rebuilding:
  //   • PDF missing (token unset then, or transient render failure) →
  //     re-render for active users only (inactive stay lazy).
  //   • Email never enqueued (no notification_log row — the enqueue at the end
  //     of the fresh path never ran) → enqueue now. Without this, the retry
  //     stopped here and the user's report email was permanently suppressed
  //     (audit 2026-07-01 WORK-2).
  const existing = await r2HeadPrivate(env, objKey).catch(() => null);
  if (existing) {
    // Read + schema-parse the stored JSON at most once across both recovery
    // paths. `undefined` = not read yet; `null` = read failed / invalid.
    let stored: MonthlyReport | null | undefined;
    const loadStored = async (): Promise<MonthlyReport | null> => {
      if (stored === undefined) {
        const r = await r2GetPrivate(env, objKey).catch(() => null);
        const parsed = r ? monthlyReportSchema.safeParse(await r.json().catch(() => null)) : null;
        stored = parsed?.success ? parsed.data : null;
      }
      return stored;
    };

    if (active) {
      const pdfExisting = await r2HeadPrivate(env, reportPdfKey(userId, monthKey)).catch(() => null);
      if (!pdfExisting) {
        const report = await loadStored();
        if (report) await renderAndStorePdf(report, firstName, monthKey, userId, env);
      }
    }

    if (prefs?.enabled && !(await emailAlreadyLogged(userId, monthKey, env))) {
      const report = await loadStored();
      if (report) {
        // The same crash window suppressed the bell the same way; the insert
        // is INSERT OR IGNORE on a deterministic id, so re-running is free.
        if (prefs.inapp_enabled) await insertReportBell(userId, monthKey, report, env);
        await enqueueReportEmail(userId, firstName, report, monthKey, env);
      }
    }
    return;
  }

  const report = await assembleMonthlyReport(userId, env, active);
  if (!report) return;

  // PRIVATE bucket — financial report payloads must never land in the
  // publicly-served compound-files bucket (LIFE-1).
  await requirePrivateR2(env).put(objKey, JSON.stringify(report), {
    httpMetadata: { contentType: "application/json" },
  });

  // Render + store the branded PDF eagerly ONLY for recently-active users —
  // they're the ones likely to open it. Inactive users (the bulk of the
  // monthly fan-out) get the PDF rendered lazily on first download via the
  // /api/reports/monthly/[month]/pdf route, so we don't fire a Chromium render
  // for every user on the 1st (the biggest Browser-Rendering cost spike).
  if (active) {
    await renderAndStorePdf(report, firstName, monthKey, userId, env);
  }

  // In-app bell — independent of the email opt-out below (a user who muted
  // the email may still want the bell, and vice-versa), gated by its own pref
  // column (inapp_monthly_report_enabled).
  if (prefs?.inapp_enabled) {
    await insertReportBell(userId, monthKey, report, env);
  }

  if (!prefs?.enabled) return;

  await enqueueReportEmail(userId, firstName, report, monthKey, env);
}

/**
 * Producer: scan every eligible user (onboarded + active sub) and enqueue one
 * `monthly_report` fanout message each. Per-user build+send runs in the
 * consumer via reportOneUser. Channel opt-outs are enforced there (a user may
 * mute email but keep the bell), so the producer scan stays pref-agnostic.
 *
 * Was an inline `BATCH=200` cursor loop — at >200 users the monthly report
 * reached everyone only over ceil(N/200) months. Fanning out covers all.
 */
export async function runMonthlyReportCron(env: MonthlyReportEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const { key: monthKey } = priorMonthRange();
  const runDate = new Date().toISOString();

  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    async (cursor, limit) => {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT p.id AS user_id
           FROM profiles p
           WHERE p.onboarding_completed_at IS NOT NULL
             AND ${ENGAGEMENT_ELIGIBLE_SQL}
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(adminEmailBind(env), cursor, limit)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => r.user_id);
    },
    (userId) => ({ kind: "monthly_report", userId, monthKey, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "monthly_report", enqueued);
  recordCronMetric(env, "monthly_report", enqueued);
  log.info("enqueued", { count: enqueued, monthKey });
}
