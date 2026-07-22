/**
 * Daily trial-to-paid email sequence.
 *
 * Folded into the daily 02:00 UTC cron rather than its own trigger — three
 * cheap range queries on `subscriptions.trial_ends_at` is much lighter than
 * three separate cron jobs and avoids triple-firing risk.
 *
 *   • ~3 days before trial_ends_at → "3 days left"   (stage key `day_4` —
 *     the keys are legacy names from the 7-day-trial era; offsets are
 *     END-anchored so they track TRIAL_DAYS automatically)
 *   • ~1 day  before trial_ends_at → "Last day"      (`day_6`)
 *   • trial ended today            → "Your trial has ended" (`day_7` — also
 *     flips the expired LOCAL card-free trial row to `cancelled`)
 *
 * Dedup via `notification_log.notification_type` rows tagged
 * `trial_day_4` / `trial_day_6` / `trial_day_7`.
 *
 * IMPORTANT: notification_type column has a CHECK constraint listing only
 * mid_month_nudge / win_of_week / monthly_report / reengagement — we map
 * trial sends to `reengagement` (still semantically accurate) and put the
 * specific stage in `email_subject`. This avoids a schema migration.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.trial-emails" });

interface TrialEmailEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

type Stage = "day_4" | "day_6" | "day_7";

interface Candidate {
  user_id:       string;
  full_name:     string | null;
  trial_ends_at: string;
}

const STAGE_OFFSET_DAYS: Record<Stage, number> = {
  day_4: 3,   // 3 days before trial end
  day_6: 1,
  day_7: 0,
};

const STAGE_SUBJECT: Record<Stage, (firstName: string) => string> = {
  day_4: (n) => `3 days left in your trial, ${n}`,
  day_6: ()  => `Last day of your Compound trial`,
  day_7: ()  => `Your trial has ended`,
};

async function alreadySent(
  db: D1Database, userId: string, stage: Stage,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `trial:${stage}:%`)
    .first<{ hit: number }>();
  return !!row;
}

/** Page size for the per-stage candidate scan. Keyset-paginated by user_id so
 *  every trial ending on the target date is covered, regardless of how many
 *  signed up that day — a fixed cap silently dropped the overflow (and, on
 *  day 7, left their stale `trialing` row un-cancelled). */
const PAGE = 500;

async function pickCandidates(
  env:    TrialEmailEnv,
  stage:  Stage,
  cursor: string,
): Promise<Candidate[]> {
  // Window: trial_ends_at falls on the target date (UTC).
  const target = new Date();
  target.setUTCDate(target.getUTCDate() + STAGE_OFFSET_DAYS[stage]);
  const yyyy_mm_dd = target.toISOString().slice(0, 10);

  // Exclude household members whose owner already covers them (read-time
  // bundling in gateForApp). Their personal trial is irrelevant to access, so
  // nagging them about it — and flipping their row to `cancelled` on day 7 —
  // would contradict the "covered by your household / Active" state they see
  // on their billing page. Coverage = the member belongs to a household they
  // don't own AND that owner's sub is active, or trialing and not yet expired
  // (same rule as gateForApp's household bundling).
  const nowIso = new Date().toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT s.user_id, p.full_name, s.trial_ends_at
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       LEFT JOIN households h ON h.id = p.household_id AND h.owner_id <> p.id
       LEFT JOIN subscriptions os ON os.user_id = h.owner_id
       WHERE s.status = 'trialing'
         AND s.trial_ends_at LIKE ?
         AND NOT (
           h.id IS NOT NULL
           AND (
             os.status = 'active'
             OR (os.status = 'trialing' AND os.trial_ends_at > ?)
           )
         )
         AND s.user_id > ?
       ORDER BY s.user_id
       LIMIT ?`,
    )
    .bind(`${yyyy_mm_dd}%`, nowIso, cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

async function sendStage(env: TrialEmailEnv, stage: Stage): Promise<number> {
  // Keyset-paginate by user_id until a short page. The day-7 status flip only
  // touches rows we've already passed (user_id <= cursor), so cancelling mid-
  // scan never disturbs a later page.
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, stage, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id, stage)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:    "trial_email",
          stage,
          userId:  c.user_id,
          firstName,
          subject: STAGE_SUBJECT[stage](firstName),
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
            `trial:${stage}:${STAGE_SUBJECT[stage](firstName)}`,
          )
          .run();

        // The trial is card-free and lives entirely in D1, so this flip is how
        // an expired trial leaves `trialing` — gateForApp enforces the cut-off
        // at request time and the `cancelled` status hands the user to the
        // winback sequence. The `billing_subscription_ref IS NULL` guard keeps
        // it off rows Paddle owns (paid checkouts), whose status only the
        // webhook writes. NOTE this same-day path is one-shot (fires only on the
        // offset-0 day, and is skipped once `alreadySent` is true), so
        // sweepExpiredCardFreeTrials() below is the idempotent backstop that
        // reconciles any row this flip missed.
        // entitlement_lost_at MUST be stamped here: the reaper's candidate
        // pre-filter only matches `entitlement_lost_at IS NOT NULL` or a row
        // still `trialing` — a cancelled row with a NULL stamp is invisible to
        // it forever, so its Plaid items keep billing (2026-07-22 finding:
        // four expired card-free trials with live bank Items). The stamp is
        // trial_ends_at — the true loss moment — which may be later today on
        // this same-day path; the reaper's grace math handles a future stamp.
        if (stage === "day_7") {
          await env.DB_CORE
            .prepare(
              `UPDATE subscriptions
               SET status              = 'cancelled',
                   cancelled_at        = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                   entitlement_lost_at = COALESCE(entitlement_lost_at, trial_ends_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                   updated_at          = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE user_id = ?
                 AND status = 'trialing'
                 AND billing_subscription_ref IS NULL`,
            )
            .bind(c.user_id)
            .run();
        }

        sent++;
      } catch (err) {
        log.error("user_stage_failed", { stage, userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  return sent;
}

/**
 * Idempotent backstop: flip EVERY expired card-free (`billing_subscription_ref
 * IS NULL`) trial that is NOT covered by a household owner from `trialing` to
 * `cancelled`. The per-stage day_7 flip in sendStage only fires on the single
 * calendar day the trial ends and only when the email path runs (it's skipped
 * once `alreadySent` is true, and never re-selected after that day), so a missed
 * cron day, a transient UPDATE failure after the notification_log insert, or a
 * member who was household-covered on day 7 whose coverage LATER ends leaves the
 * row stuck `trialing` with a past `trial_ends_at` forever. Every engagement
 * producer (weekly-score / wins / nudge / monthly-report / weekly-digest /
 * daily-safe-to-spend) scans `status IN ('active','trialing')` with no
 * `trial_ends_at` guard, so a stuck row keeps getting mail/push after the user
 * churned. Running this on every daily cron reconciles those stranded rows.
 *
 * Coverage is re-evaluated here (not snapshotted) so a member is flipped only
 * once their owner's sub is no longer active/non-expired-trialing — the SAME
 * household-bundling rule pickCandidates / gateForApp use. Rows Paddle owns
 * (paid checkouts, non-null ref) are never touched. Idempotent: already
 * `cancelled` rows don't match `status = 'trialing'`.
 *
 * Both this sweep and the day_7 flip stamp `entitlement_lost_at` (=
 * trial_ends_at) — the entitlement reaper only ever scans cancelled rows via
 * that stamp, so an unstamped flip strands the user's Plaid items billing
 * forever (migration 0146 backfilled the rows flipped before the stamp
 * existed).
 */
export async function sweepExpiredCardFreeTrials(env: TrialEmailEnv): Promise<number> {
  const nowIso = new Date().toISOString();
  const res = await env.DB_CORE
    .prepare(
      `UPDATE subscriptions
       SET status              = 'cancelled',
           cancelled_at        = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           entitlement_lost_at = COALESCE(entitlement_lost_at, trial_ends_at),
           updated_at          = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE status = 'trialing'
         AND billing_subscription_ref IS NULL
         AND trial_ends_at IS NOT NULL
         AND trial_ends_at < ?
         AND NOT EXISTS (
           SELECT 1
           FROM profiles p
           JOIN households h     ON h.id = p.household_id AND h.owner_id <> p.id
           JOIN subscriptions os ON os.user_id = h.owner_id
           WHERE p.id = subscriptions.user_id
             AND (
               os.status = 'active'
               OR (os.status = 'trialing' AND os.trial_ends_at > ?)
             )
         )`,
    )
    .bind(nowIso, nowIso)
    .run();
  return res.meta?.changes ?? 0;
}

export async function runTrialEmailSequence(env: TrialEmailEnv): Promise<void> {
  const [d4, d6, d7] = await Promise.all([
    sendStage(env, "day_4"),
    sendStage(env, "day_6"),
    sendStage(env, "day_7"),
  ]);
  // Reconcile any expired card-free trials the one-shot day_7 flip missed
  // (transient failure, skipped cron day, or a household member whose coverage
  // lapsed after their own trial ended). Best-effort — a failure here just
  // retries on the next daily run.
  let swept = 0;
  try {
    swept = await sweepExpiredCardFreeTrials(env);
  } catch (err) {
    log.error("expired_trial_sweep_failed", { err });
  }
  log.info("sequence_complete", { day_4: d4, day_6: d6, day_7: d7, trials_swept: swept });
}
