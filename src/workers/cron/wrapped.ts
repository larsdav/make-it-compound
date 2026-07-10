/**
 * Compound Wrapped delivery cron (growth plan WS-14) — fired by the 09:00 UTC
 * dispatcher daily from Dec 26 through Dec 31. Per-user once-ever dedupe
 * (`wrapped-<year>`) makes the repeat firings free retries: a user missed on
 * the 26th (D1 blip, deploy) is picked up on a later day, and already-notified
 * users no-op.
 *
 * Cheap by design: the per-user work only runs the ACTIVITY GATE (distinct
 * active months in the ledger) per candidate — the full Wrapped aggregation
 * happens when the user opens /app/wrapped. Gates:
 *   • subscription active/trialing + onboarding completed (candidates query)
 *   • ≥ MIN_WRAPPED_MONTHS distinct months of transactions this year
 *   • in-app + push gated by `milestones_enabled` (it's a celebration);
 *     the email leg additionally respects `email_wins_enabled` and carries
 *     the wins unsubscribe channel (Wrapped is the year-scale win email).
 *
 * Producer/consumer split (2026-07-10 perf audit): this used to be a flat
 * `LIMIT 5000` candidate scan with an inline per-candidate loop (notification
 * dedup read, prefs read, a household-scoped ledger query, notify(), an email
 * enqueue) all inside ONE cron invocation — several thousand candidates would
 * blow the ~1,000-subrequest-per-invocation ceiling. The producer
 * (`runWrappedCron`) now keyset-paginates the SAME eligible-user query and
 * enqueues one `wrapped` fanout message per candidate; `wrappedOneUser` runs
 * the exact per-candidate body in the fanout consumer, one message at a time.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { Queue } from "@cloudflare/workers-types";
import { notify } from "@/lib/notifications";
import { getNotificationPrefs } from "@/lib/notification-prefs";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { wrappedWindow, MIN_WRAPPED_MONTHS } from "@/lib/reports/annual";
import { ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind, scanAndEnqueue } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.wrapped" });

interface WrappedCronEnv extends CompoundEnv {
  EMAIL_QUEUE:  Queue<unknown>;
  FANOUT_QUEUE: Queue<unknown>;
}

/** Producer page size — ids per keyset-pagination scan. The expensive
 *  per-user work (activity gate + notify + email) runs later in the fanout
 *  consumer, so this just bounds the producer's own result-set size, not the
 *  total users covered — every eligible user gets a message every run. */
const SCAN_PAGE = 1_000;

/**
 * Gate + deliver one user's Wrapped notification (+ email). Runs in the
 * fanout consumer. Idempotent: notify()'s deterministic `wrapped-<year>-<userId>`
 * dedupeId makes a queue retry a no-op. The user id MUST be part of the id —
 * notifications.id is a global PK, so a year-only id collides across users
 * and every user after the first silently loses their notification (the
 * engagement contract's net-worth-rung bug class, 2026-07-09).
 */
export async function wrappedOneUser(
  userId: string,
  year:   number,
  env:    WrappedCronEnv,
): Promise<void> {
  const { from, to } = wrappedWindow(year);

  // Once-ever short-circuit BEFORE any other per-user queries — most users
  // are already done by the 27th.
  const { notificationExists } = await import("@/lib/notifications");
  if (await notificationExists(userId, `wrapped-${year}-${userId}`, env)) return;

  const prefs = await getNotificationPrefs(env.DB_CORE, userId);
  if (!prefs.milestonesEnabled) return;

  // Activity gate — a thin year gets no push (hollow is worse than silent).
  const scope = await getHouseholdReadScope(userId, env);
  const txnSc = householdScopeSql(scope, "user_id");
  const months = await ledgerForUser(userId, env)
    .prepare(
      `SELECT COUNT(DISTINCT substr(date, 1, 7)) AS m FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ?`,
    )
    .bind(...txnSc.binds, from, to)
    .first<{ m: number }>();
  if ((months?.m ?? 0) < MIN_WRAPPED_MONTHS) return;

  const id = await notify({
    userId,
    type:      "system",
    title:     `Your ${year} Wrapped is ready 🎁`,
    body:      "A year of small money decisions, added up. See what compounded — and grab a share card that never shows your balances.",
    actionUrl: "/app/wrapped",
    metadata:  { subtype: "wrapped", year: String(year) },
    dedupeId:  `wrapped-${year}-${userId}`,
  }, env);
  if (!id) return;

  if (!prefs.emailWinsEnabled) return;

  // full_name/unsubscribe_token aren't in the fanout message (the producer
  // scan only carries the id) — fetched here, lazily, only once we know the
  // email leg is actually going out.
  const profile = await env.DB_CORE
    .prepare("SELECT full_name, unsubscribe_token FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ full_name: string | null; unsubscribe_token: string | null }>();
  if (!profile?.unsubscribe_token) return;

  const firstName = (profile.full_name?.split(" ")[0] ?? "there").trim() || "there";
  await env.EMAIL_QUEUE.send({
    type:       "wrapped",
    userId,
    firstName,
    year,
    unsubToken: profile.unsubscribe_token,
  });
}

/**
 * Producer: scan every eligible user (onboarded + engagement-eligible) and
 * enqueue one `wrapped` fanout message each. The activity gate + delivery
 * run in the consumer via wrappedOneUser.
 *
 * Was a flat `LIMIT 5000` scan with an inline per-candidate loop — every
 * candidate's dedup/prefs/activity/notify/email work ran inside the SAME
 * cron invocation. Fanning out gives every eligible user a message every run
 * with no inline CPU/subrequest cliff.
 */
export async function runWrappedCron(env: WrappedCronEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const year = new Date().getUTCFullYear();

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
    (userId) => ({ kind: "wrapped", userId, year }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "wrapped", enqueued);
  recordCronMetric(env, "wrapped", enqueued);
  log.info("enqueued", { year, users: enqueued });
}
