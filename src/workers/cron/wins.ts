/**
 * Friday Win-of-the-Week cron — fires at 15:00 UTC.
 *
 * For every eligible user, runs the win detector. If a genuine win exists,
 * persist it to `weekly_wins` and (unless the user opted out) enqueue a
 * celebration email via compound-email-queue.
 *
 * If no win → no row, no email. Hollow wins are worse than silence.
 */

import type { D1Database, Queue, KVNamespace } from "@cloudflare/workers-types";
import { detectWin, mondayOfThisWeek } from "@/lib/wins/detector";
import { signUnsubToken } from "@/lib/unsub-token";
import { getReferralCodeForEmail } from "@/lib/referrals";
import { scanAndEnqueue, sendWindowDelaySeconds, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.wins" });

interface WinsCronEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  DB_AUDIT:     D1Database;
  EMAIL_QUEUE:  Queue<unknown>;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
  // Bell + push leg (2026-07-09) — present on the consumer worker at runtime;
  // optional so detector-only tests don't have to stub delivery bindings.
  // Without DB_NOTIFS + NOTIFICATION_HUB the bell/push leg self-skips.
  DB_NOTIFS?:        D1Database;
  NOTIFICATION_HUB?: import("@cloudflare/workers-types").DurableObjectNamespace;
  FCM_SERVICE_ACCOUNT_JSON?: string;
  VAPID_PUBLIC_KEY?:  string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?:     string;
}

/** Producer page size for the eligible-user scan. */
const SCAN_PAGE = 1_000;

/**
 * Detect + deliver one user's weekly win. Runs in the fanout consumer.
 * Idempotent: the weekly_wins row is `ON CONFLICT (user_id, week_start) DO
 * NOTHING`, and the email only sends when this run inserted the row, so a
 * queue retry never double-celebrates.
 */
export async function winOneUser(
  userId:    string,
  weekStart: string,
  env:       WinsCronEnv,
): Promise<void> {
  const win = await detectWin(userId, env);
  if (!win) return;

  // Persist (idempotent on (user_id, week_start)). meta.changes tells us
  // whether THIS run created the row — only then do we email, so a retry or a
  // re-run within the week can't send twice.
  const ins = await env.DB_CORE
    .prepare(
      `INSERT INTO weekly_wins (id, user_id, win_type, win_title, win_narrative, week_start)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, week_start) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), userId, win.winType, win.winTitle, win.winNarrative, weekStart)
    .run();
  if ((ins.meta?.changes ?? 0) === 0) return; // already detected this week — no re-send

  const prefs = await env.DB_CORE
    .prepare(
      `SELECT p.full_name,
              COALESCE(np.email_wins_enabled, 1) AS wins_enabled,
              COALESCE(np.milestones_enabled, 1) AS milestones_enabled
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       WHERE p.id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ full_name: string | null; wins_enabled: number; milestones_enabled: number }>();

  // ── Bell + push leg (2026-07-09) ─────────────────────────────────────────
  // The win used to be email-only — the one weekly engagement type with no
  // in-app/push delivery, while lower-value alerts all had one. Same pattern
  // as daily-safe-to-spend: a `system`-type row with metadata.subtype (avoids
  // a notifications CHECK rebuild), deterministic id keyed to the week, push
  // only on first insert. Gated on the Milestones & Celebrations toggle
  // (migration 0120) — the email keeps its own email_wins_enabled gate below.
  if (prefs?.milestones_enabled && env.DB_NOTIFS && env.NOTIFICATION_HUB) {
    try {
      const idSeed = `${userId}|win_week|${weekStart}`;
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(idSeed));
      const idHash = Array.from(new Uint8Array(buf)).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
      const notifId = `win_week_${idHash}`;
      const title = `🎉 ${win.winTitle}`;

      const bell = await env.DB_NOTIFS
        .prepare(
          `INSERT OR IGNORE INTO notifications
             (id, user_id, type, title, body, action_url, metadata)
           VALUES (?, ?, 'system', ?, ?, '/app', ?)`,
        )
        .bind(
          notifId, userId, title, win.winNarrative,
          JSON.stringify({ subtype: "win_of_week", weekStart, winType: win.winType }),
        )
        .run();
      if ((bell.meta?.changes ?? 0) > 0) {
        const { deliverNotification } = await import("../push-delivery");
        await deliverNotification(env as never, userId, {
          id: notifId, type: "system", title, body: win.winNarrative, actionUrl: "/app",
        }).catch(() => undefined);
      }
    } catch (err) {
      log.warn("win_bell_failed", { userId, err });
    }
  }

  if (!prefs?.wins_enabled) return;

  const firstName  = (prefs.full_name?.split(" ")[0] ?? "there").trim() || "there";
  const unsubToken = await signUnsubToken(userId, "wins");
  // Best-effort referral nudge (give-a-month-get-a-month) — null when the
  // user is ineligible or anything errors, in which case the email renders
  // exactly as before. Never blocks the send.
  const referralCode = await getReferralCodeForEmail(env, userId);

  await env.EMAIL_QUEUE.send({
    type:         "win_of_week",
    userId,
    firstName,
    subject:      `🎉 Win of the week: ${win.winTitle}`,
    winTitle:     win.winTitle,
    winNarrative: win.winNarrative,
    unsubToken,
    ...(referralCode ? { referralCode } : {}),
  });

  // Stamp email_sent_at + log the notification in one batch — two serial
  // awaits collapsed into a single D1 round-trip.
  const sentAt = new Date().toISOString();
  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `UPDATE weekly_wins SET email_sent_at = ?
         WHERE user_id = ? AND week_start = ?`,
      )
      .bind(sentAt, userId, weekStart),
    env.DB_CORE
      .prepare(
        `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
         VALUES (?, ?, 'win_of_week', ?, ?)`,
      )
      .bind(crypto.randomUUID(), userId, sentAt, `Win of the week: ${win.winTitle}`),
  ]);
}

/**
 * Producer: scan every eligible user (onboarded + active sub) and enqueue one
 * `weekly_win` fanout message each. Detection + send runs in the consumer via
 * winOneUser; the wins opt-out is enforced there (a user may want the in-app
 * win row but not the email), so the producer scan stays pref-agnostic.
 *
 * Was an inline `LIMIT 200` with NO cursor — only ~200 users (arbitrary row
 * order) ever got a win, the same ones every week. Fanning out covers all.
 */
export async function runWinsCron(env: WinsCronEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const weekStart = mondayOfThisWeek();
  const runDate   = new Date().toISOString();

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
      // The bell/push leg makes timing matter: shift delivery into the
      // user's 09:00–20:59 local window (Friday 15:00 UTC is 7–8am Pacific).
      return (results ?? []).map((r) => ({
        id: r.user_id,
        delaySeconds: sendWindowDelaySeconds(r.tz),
      }));
    },
    (userId) => ({ kind: "weekly_win", userId, weekStart, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "wins", enqueued);
  recordCronMetric(env, "wins", enqueued);
  log.info("enqueued", { count: enqueued, weekStart });
}
