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
 *   • push only on the first insert; deliverNotification quiet-hours-gates it
 *     (22:00–07:00 local) so the "morning" push never lands overnight.
 *
 * Skipped when the user has no month activity yet (no income and no spend) —
 * a Safe-to-Spend figure built from zero data is noise, and a hollow daily
 * push is worse than silence (same principle as the wins/digest crons).
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import { computeSafeToSpend } from "@/lib/budget/safe-to-spend";
import { scanAndEnqueue } from "./fanout-producer";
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
  } else {
    body = `You're ${fmtUsd(sts.safeToSpendCents)} over your safe-to-spend for the month. Tap to see where.`;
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
          `SELECT p.id AS user_id
           FROM profiles p
           JOIN subscriptions s ON s.user_id = p.id
           WHERE p.onboarding_completed_at IS NOT NULL
             AND s.status IN ('active','trialing')
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(cursor, limit)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => r.user_id);
    },
    (userId) => ({ kind: "daily_safe_to_spend", userId, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "daily_safe_to_spend", enqueued);
  recordCronMetric(env, "daily_safe_to_spend", enqueued);
  log.info("enqueued", { users: enqueued });
}
