/**
 * Friday Win-of-the-Week cron — fires at 15:00 UTC.
 *
 * For every eligible user, runs the win detector. If a genuine win exists,
 * persist it to `weekly_wins` and (unless the user opted out) enqueue a
 * celebration email via compound-email-queue.
 *
 * If no win → no row, no email. Hollow wins are worse than silence.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { detectWin, mondayOfThisWeek } from "@/lib/wins/detector";
import { signUnsubToken } from "@/lib/unsub-token";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.wins" });

interface WinsCronEnv {
  DB_CORE:     D1Database;
  DB_LEDGER:   D1Database;
  DB_AUDIT:    D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

const BATCH = 200;

export async function runWinsCron(env: WinsCronEnv): Promise<void> {
  const weekStart = mondayOfThisWeek();

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name,
              COALESCE(np.email_wins_enabled, 1) AS wins_enabled
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       JOIN subscriptions s ON s.user_id = p.id
       WHERE p.onboarding_completed_at IS NOT NULL
         AND s.status IN ('active','trialing')
       LIMIT ?`,
    )
    .bind(BATCH)
    .all<{ user_id: string; full_name: string | null; wins_enabled: number }>();

  let detected = 0;
  let emailed  = 0;

  for (const u of results ?? []) {
    try {
      const win = await detectWin(u.user_id, env);
      if (!win) continue;
      detected++;

      // Persist (idempotent on (user_id, week_start)).
      await env.DB_CORE
        .prepare(
          `INSERT INTO weekly_wins (id, user_id, win_type, win_title, win_narrative, week_start)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, week_start) DO NOTHING`,
        )
        .bind(crypto.randomUUID(), u.user_id, win.winType, win.winTitle, win.winNarrative, weekStart)
        .run();

      if (!u.wins_enabled) continue;

      const firstName  = (u.full_name?.split(" ")[0] ?? "there").trim() || "there";
      const unsubToken = await signUnsubToken(u.user_id, "wins");

      await env.EMAIL_QUEUE.send({
        type:         "win_of_week",
        userId:       u.user_id,
        firstName,
        subject:      `🎉 Win of the week: ${win.winTitle}`,
        winTitle:     win.winTitle,
        winNarrative: win.winNarrative,
        unsubToken,
      });

      // Stamp email_sent_at + log the notification in one batch — two
      // serial awaits collapsed into a single D1 round-trip.
      const sentAt = new Date().toISOString();
      await env.DB_CORE.batch([
        env.DB_CORE
          .prepare(
            `UPDATE weekly_wins SET email_sent_at = ?
             WHERE user_id = ? AND week_start = ?`,
          )
          .bind(sentAt, u.user_id, weekStart),
        env.DB_CORE
          .prepare(
            `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
             VALUES (?, ?, 'win_of_week', ?, ?)`,
          )
          .bind(crypto.randomUUID(), u.user_id, sentAt, `Win of the week: ${win.winTitle}`),
      ]);

      emailed++;
    } catch (err) {
      log.error("user_failed", { userId: u.user_id, err });
    }
  }

  log.info("summary", { detected, emailed });
}
