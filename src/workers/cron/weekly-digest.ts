/**
 * Sunday "your week with money" digest — fired by the 09:00 UTC dispatcher
 * on dayOfWeek === 0 (see queue-consumer.ts scheduled handler; per its
 * rules this is NOT a new wrangler cron entry).
 *
 * One in-app + push notification per user per week, composed
 * DETERMINISTICALLY from data other jobs already computed — no model call,
 * so it needs no ai_opt_out gate and costs nothing per user:
 *   • spend this week vs last week (household-scoped, transfer-excluded,
 *     one-offs included — this is a story, not a budget judgment)
 *   • the week's top spending category
 *   • latest budget-health score + delta (Monday's weekly-score cron)
 *   • the week's win, if Friday's wins cron found one
 *
 * Delivery follows the bill-reminders pattern: direct
 * `weekly_digest_enabled` pref check (migration 0101), a `system`-type
 * notification row with metadata.subtype = "weekly_digest", deterministic
 * id + INSERT OR IGNORE for idempotency, push only on first insert.
 *
 * Quiet weeks are skipped (no transactions → no digest). Hollow digests
 * are worse than silence — same principle as the wins cron.
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdScoreHistory, type HouseholdScoreRow } from "@/lib/health-score-read";
import { scanAndEnqueue, sendWindowDelaySeconds, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.weekly-digest" });

interface WeeklyDigestEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  DB_NOTIFS:    D1Database;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  NOTIFICATION_HUB: import("@cloudflare/workers-types").DurableObjectNamespace;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
}

const SCAN_PAGE = 1_000;

function fmtUsd(cents: number): string {
  return `$${(Math.abs(cents) / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** ISO YYYY-MM-DD for `days` days before the run date. */
function daysAgoIso(runDate: string, days: number): string {
  return new Date(Date.parse(runDate) - days * 86_400_000).toISOString().slice(0, 10);
}

/** Compose + deliver one user's digest. Runs in the fanout consumer. */
export async function digestOneUser(
  userId:  string,
  runDate: string,
  env:     WeeklyDigestEnv,
): Promise<void> {
  const { getNotificationPrefs } = await import("@/lib/notification-prefs");
  const prefs = await getNotificationPrefs(env.DB_CORE, userId);
  if (!prefs.weeklyDigestEnabled) return;

  const cfEnv = env as unknown as CompoundEnv;
  const scope = await getHouseholdReadScope(userId, cfEnv);
  const txnSc = householdScopeSql(scope, "user_id");
  // Household sums need the household-union exclusion — the single-user
  // transfer list here counted the other member's transfers as digest spend
  // (same class as the 2026-07-10 weekly-score split-score bug).
  const xSc = await cashflowExclusionClauseForUsers(scope.userIds, cfEnv);

  const todayIso     = runDate.slice(0, 10);
  const weekStartIso = daysAgoIso(todayIso, 7);
  const priorStartIso = daysAgoIso(todayIso, 14);

  // This week vs last week (two simple sums — bind order stays obvious).
  const [thisWeekRow, lastWeekRow] = await Promise.all([
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...txnSc.binds, weekStartIso, todayIso, ...xSc.binds)
      .first<{ total: number }>(),
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...txnSc.binds, priorStartIso, weekStartIso, ...xSc.binds)
      .first<{ total: number }>(),
  ]);
  const thisWeek = thisWeekRow?.total ?? 0;
  const lastWeek = lastWeekRow?.total ?? 0;

  // Quiet week → no digest.
  if (thisWeek === 0) return;

  // Top category of the week (id → name via core; archived rows still
  // resolve — id lookup, never an active-only list).
  const topCat = await ledgerForUser(userId, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id ORDER BY spent DESC LIMIT 1`,
    )
    .bind(...txnSc.binds, weekStartIso, todayIso, ...xSc.binds)
    .first<{ category_id: string | null; spent: number }>();
  let topCatName: string | null = null;
  if (topCat?.category_id) {
    const cat = await env.DB_CORE
      .prepare("SELECT name FROM categories WHERE id = ? LIMIT 1")
      .bind(topCat.category_id)
      .first<{ name: string }>();
    topCatName = cat?.name ?? null;
  }

  // Latest two health scores → delta (Monday's cron writes them). Resolved
  // via the shared household-deduped reader (lib/health-score-read) — a raw
  // budget_health_scores query here showed household partners two different
  // numbers (the 2026-07-10 dashboard-47-vs-Progress-79 incident class).
  const scoreRows = await getHouseholdScoreHistory(userId, cfEnv, 2)
    .catch(() => [] as HouseholdScoreRow[]);
  const latestScore = scoreRows[0]?.score ?? null;
  const priorScore  = scoreRows[1]?.score ?? null;

  // The week's win (Friday's cron).
  const win = await env.DB_CORE
    .prepare(
      `SELECT win_title FROM weekly_wins
       WHERE user_id = ? AND week_start >= ? ORDER BY week_start DESC LIMIT 1`,
    )
    .bind(userId, weekStartIso)
    .first<{ win_title: string }>()
    .catch(() => null);

  // ── Compose ───────────────────────────────────────────────────────────
  const parts: string[] = [];
  if (lastWeek > 0) {
    const deltaPct = Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
    if (deltaPct <= -3) {
      parts.push(`You spent ${fmtUsd(thisWeek)} this week — ${Math.abs(deltaPct)}% less than last week. Nice.`);
    } else if (deltaPct >= 3) {
      parts.push(`You spent ${fmtUsd(thisWeek)} this week — ${deltaPct}% more than last week.`);
    } else {
      parts.push(`You spent ${fmtUsd(thisWeek)} this week, right in line with last week.`);
    }
  } else {
    parts.push(`You spent ${fmtUsd(thisWeek)} this week.`);
  }
  if (topCatName && topCat) {
    parts.push(`Biggest category: ${topCatName} (${fmtUsd(topCat.spent)}).`);
  }
  if (latestScore !== null) {
    const delta = priorScore !== null ? latestScore - priorScore : 0;
    const deltaStr = delta > 0 ? ` (+${delta})` : delta < 0 ? ` (${delta})` : "";
    parts.push(`Budget health: ${latestScore}${deltaStr}.`);
  }
  if (win?.win_title) {
    parts.push(`This week's win: ${win.win_title} 🎉`);
  }

  const title = "Your week with money";
  const body  = parts.join(" ");

  // Deterministic id keyed to the digest week → INSERT OR IGNORE makes a
  // queue retry a no-op and the push fires only on the first insert.
  const idSeed = `${userId}|digest|${weekStartIso}`;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(idSeed));
  const idHash = Array.from(new Uint8Array(buf)).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  const id = `weekly_digest_${idHash}`;

  const ins = await env.DB_NOTIFS
    .prepare(
      `INSERT OR IGNORE INTO notifications
         (id, user_id, type, title, body, action_url, metadata)
       VALUES (?, ?, 'system', ?, ?, '/app', ?)`,
    )
    .bind(
      id, userId, title, body,
      JSON.stringify({ subtype: "weekly_digest", week_start: weekStartIso }),
    )
    .run();

  if ((ins.meta?.changes ?? 0) > 0) {
    const { deliverNotification } = await import("../push-delivery");
    await deliverNotification(env as never, userId, {
      id, type: "system", title, body, actionUrl: "/app",
    }).catch(() => undefined);
  }
}

/** Producer: enqueue one weekly_digest message per eligible user. */
export async function runWeeklyDigestCron(env: WeeklyDigestEnv): Promise<void> {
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
      // Sunday 09:00 UTC is 1–4am US — shift into the local send window.
      return (results ?? []).map((r) => ({
        id: r.user_id,
        delaySeconds: sendWindowDelaySeconds(r.tz),
      }));
    },
    (userId) => ({ kind: "weekly_digest", userId, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "weekly_digest", enqueued);
  recordCronMetric(env, "weekly_digest", enqueued);
  log.info("enqueued", { users: enqueued });
}
