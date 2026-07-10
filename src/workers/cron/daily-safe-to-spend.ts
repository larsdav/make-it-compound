/**
 * Daily "safe to spend" summary — the daily-return engagement hook.
 *
 * Fired by the 09:00 UTC dispatcher EVERY day (see queue-consumer.ts scheduled
 * handler; per its rules this is NOT a new wrangler cron entry). Writes one
 * in-app + push notification per active user per day carrying the live month's
 * Safe-to-Spend figure — the same number the dashboard hero shows, because both
 * read the one canonical helper (lib/budget/safe-to-spend.ts). The push never
 * disagrees with the app.
 *
 * Delivery follows the weekly-digest pattern exactly:
 *   • direct `daily_summary_enabled` pref check (migration 0110)
 *   • a `system`-type notification row with metadata.subtype = "daily_safe_to_spend"
 *   • deterministic id (user|day) + INSERT OR IGNORE for idempotency
 *   • push only on the first insert, via deliverNotification.
 *
 * Skipped when the user has no month activity yet (no income and no spend) —
 * a Safe-to-Spend figure built from zero data is noise, and a hollow daily
 * push is worse than silence (same principle as the wins/digest crons).
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import { computeSafeToSpend } from "@/lib/budget/safe-to-spend";
import { scanAndEnqueue, sendWindowDelaySeconds, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.daily-safe-to-spend" });

interface DailySafeToSpendEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  DB_NOTIFS:    D1Database;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  NOTIFICATION_HUB: import("@cloudflare/workers-types").DurableObjectNamespace;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  FCM_SERVICE_ACCOUNT_JSON?: string;
  VAPID_PUBLIC_KEY?:  string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?:     string;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
}

const SCAN_PAGE = 1_000;

function fmtUsd(cents: number): string {
  return `$${(Math.abs(cents) / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** Compose + deliver one user's daily summary. Runs in the fanout consumer. */
export async function dailySafeToSpendOneUser(
  userId:  string,
  runDate: string,
  env:     DailySafeToSpendEnv,
): Promise<void> {
  const { getNotificationPrefs } = await import("@/lib/notification-prefs");
  const prefs = await getNotificationPrefs(env.DB_CORE, userId);
  if (!prefs.dailySummaryEnabled) return;

  const sts = await computeSafeToSpend(userId, env as unknown as CompoundEnv);

  // No activity this month yet → the figure is meaningless. Stay silent.
  if (sts.totalIncomeCents === 0 && sts.totalSpentCents === 0) return;

  // ── Compose ───────────────────────────────────────────────────────────
  const title = "Safe to spend";
  let body: string;
  if (sts.safeToSpendCents >= 0) {
    body =
      `You have ${fmtUsd(sts.safeToSpendCents)} left to spend this month` +
      (sts.daysLeft > 1
        ? ` — about ${fmtUsd(sts.safePerDayCents)}/day for the next ${sts.daysLeft} days.`
        : ` for the rest of today.`);
  } else if (sts.safeToSpendSource === "pay_yourself_first") {
    // PYF's figure IS overspend: available-to-spend minus month spend.
    body = `You've spent ${fmtUsd(sts.safeToSpendCents)} more than your available-to-spend this month. Tap to see where.`;
  } else {
    // The default figure nets month-to-date income against spend + upcoming
    // bills + goal set-asides — "you're $X over" read as an overspending
    // accusation (the 2026-07-09 "$23,792 over" confusion), so say what the
    // gap actually is.
    body = `Spending plus upcoming bills put you ${fmtUsd(sts.safeToSpendCents)} past this month's income so far. Tap to see where.`;
  }

  // Deterministic id keyed to the calendar day → INSERT OR IGNORE makes a
  // queue retry a no-op and the push fires only on the first insert.
  const todayIso = runDate.slice(0, 10);
  const idSeed = `${userId}|daily_sts|${todayIso}`;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(idSeed));
  const idHash = Array.from(new Uint8Array(buf)).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  const id = `daily_sts_${idHash}`;

  const ins = await env.DB_NOTIFS
    .prepare(
      `INSERT OR IGNORE INTO notifications
         (id, user_id, type, title, body, action_url, metadata)
       VALUES (?, ?, 'system', ?, ?, '/app', ?)`,
    )
    .bind(
      id, userId, title, body,
      JSON.stringify({ subtype: "daily_safe_to_spend", date: todayIso, source: sts.safeToSpendSource }),
    )
    .run();

  if ((ins.meta?.changes ?? 0) > 0) {
    const { deliverNotification } = await import("../push-delivery");
    await deliverNotification(env as never, userId, {
      id, type: "system", title, body, actionUrl: "/app",
    }).catch(() => undefined);
  }
}

/** Producer: enqueue one daily_safe_to_spend message per eligible user. */
export async function runDailySafeToSpendCron(env: DailySafeToSpendEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const runDate = new Date().toISOString();

  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    async (cursor, limit) => {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT p.id AS user_id, p.preferred_timezone AS tz
           FROM profiles p
           WHERE p.onboarding_completed_at IS NOT NULL
             AND ${ENGAGEMENT_ELIGIBLE_SQL}
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(adminEmailBind(env), cursor, limit)
        .all<{ user_id: string; tz: string | null }>();
      // Shift delivery into the user's 09:00–20:59 local window — the 09:00
      // UTC dispatch lands 1–4am for US timezones otherwise.
      return (results ?? []).map((r) => ({
        id: r.user_id,
        delaySeconds: sendWindowDelaySeconds(r.tz),
      }));
    },
    (userId) => ({ kind: "daily_safe_to_spend", userId, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "daily_safe_to_spend", enqueued);
  recordCronMetric(env, "daily_safe_to_spend", enqueued);
  log.info("enqueued", { users: enqueued });
}
