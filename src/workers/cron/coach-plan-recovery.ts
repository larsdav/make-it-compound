/**
 * Approved-but-never-subscribed coach recovery (one email, once ever).
 *
 * Runs daily from the 09:00 UTC dispatcher (queue-consumer.ts). Approval
 * (lib/coach/applications.ts) flips `coach_profiles.application_status` to
 * 'approved' + `profiles.role` to 'coach' but deliberately provisions NO
 * coach_subscriptions row — the coach must visit /coach/onboarding and pick
 * a plan (Paddle trial; the webhook is the sole writer of that table). This
 * cron targets the resulting gap: approved ≥ COACH_PLAN_RECOVERY_OFFSET_DAYS
 * (3) days ago with NO coach_subscriptions row AT ALL ("never subscribed" —
 * a cancelled/past_due row means they DID subscribe once; churn recovery is
 * a different conversation and this copy would read wrong).
 *
 * Relationship to the pre-existing day-7 reminder: `daily.ts`'s
 * notifyCoachesWithoutSubscription already sends ONE `coach_activation_
 * reminder` at approved+7d (KV `coach:activation_reminder:<coachId>`,
 * once-ever). This email is the earlier day-3 first touch with pricing/seat
 * copy; together they form a 2-touch recovery sequence. To avoid re-mailing
 * the HISTORICAL backlog (coaches approved long ago who already got that
 * day-7 reminder), a candidate whose legacy KV marker exists is skipped —
 * one recovery conversation per coach across BOTH crons.
 *
 * The platform-admin founder is excluded with the two-signal check
 * (`role='admin'` AND email = ADMIN_EMAIL — inverse of
 * ENGAGEMENT_ELIGIBLE_SQL, same adminEmailBind). Dedup is once-ever via
 * notification_log (`reengagement`, subject `coach_plan_recovery:…`);
 * subscribing (a coach_subscriptions row appearing) drops the coach out of
 * the scan for free. Delivery: `type:"coach_plan_recovery"` through the
 * standard sendQueuedEmail pipeline (USER_DRIP_TYPES — marketing safeguards
 * + product_updates unsubscribe footer + the KV send-idempotency marker
 * `email_sent:coach_plan_recovery:<email>:`). Body in
 * lib/email/templates/coach-funnel.ts (price + included seats derived from
 * COACH_PLANS, never hard-coded).
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import { COACH_PLAN_RECOVERY_OFFSET_DAYS, COACH_PLAN_RECOVERY_SUBJECT } from "@/lib/email/templates/coach-funnel";
import { adminEmailBind } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-plan-recovery" });

export interface CoachPlanRecoveryEnv {
  DB_CORE:     D1Database;
  KV_CACHE:    KVNamespace;
  EMAIL_QUEUE: Queue<unknown>;
  ADMIN_EMAIL?: string;
}

const PAGE = 200;
const DAY_MS = 86_400_000;

interface Candidate {
  user_id:   string;
  full_name: string | null;
}

async function alreadySent(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE 'coach_plan_recovery:%'
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: CoachPlanRecoveryEnv, cursor: string): Promise<Candidate[]> {
  const cutoffIso = new Date(Date.now() - COACH_PLAN_RECOVERY_OFFSET_DAYS * DAY_MS).toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cp.id AS user_id, p.full_name
       FROM coach_profiles cp
       JOIN profiles p ON p.id = cp.id
       LEFT JOIN notification_preferences np ON np.user_id = cp.id
       WHERE cp.application_status = 'approved'
         AND cp.approved_at IS NOT NULL
         AND cp.approved_at <= ?
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND NOT (p.role = 'admin' AND lower(p.email) = ?)
         AND NOT EXISTS (
           SELECT 1 FROM coach_subscriptions cs WHERE cs.coach_id = cp.id
         )
         AND cp.id > ?
       ORDER BY cp.id
       LIMIT ?`,
    )
    .bind(cutoffIso, adminEmailBind(env), cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

export async function runCoachPlanRecoveryCron(env: CoachPlanRecoveryEnv): Promise<void> {
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id)) continue;
        // Backlog guard: the legacy day-7 activation reminder already had
        // this conversation with them — one recovery email per coach across
        // both crons. (Best-effort read; a KV failure falls through to send
        // — the notification_log dedup still makes THIS email once-ever.)
        const legacyReminded = await env.KV_CACHE
          .get(`coach:activation_reminder:${c.user_id}`)
          .catch(() => null);
        if (legacyReminded) continue;

        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "coach_plan_recovery",
          userId:    c.user_id,
          firstName,
        });

        // Producer-side once-ever dedup marker, written after the enqueue.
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
            `coach_plan_recovery:${COACH_PLAN_RECOVERY_SUBJECT}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-coach isolation — one failure never aborts the run; the dedup
        // row was not written, so tomorrow's run retries.
        log.error("coach_recovery_failed", { userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  log.info("coach_plan_recovery_complete", { sent });
}
