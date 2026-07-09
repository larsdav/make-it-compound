/**
 * Sponsored-seat utilization nudge (monthly, 1st of the month).
 *
 * Registered in the 09:00 UTC dispatcher (queue-consumer.ts) under the same
 * `dayOfMonth === 1` gate as runMonthlyReportCron. Targets LIVE coach
 * subscriptions (status 'active', or 'trialing' with an unexpired trial —
 * the same liveness rule as lib/coach/sponsorship.ts's coachSubLive, since a
 * live-trial coach can sponsor included seats too) whose plan's included
 * sponsored-seat allotment (COACH_PLAN_BY_KEY — single source of truth,
 * lib/coach/plans.ts) exceeds their ACTIVE sponsored_seats count by at least
 * COACH_SEAT_UTILIZATION_MIN_UNUSED (3). Only status='active' seat rows
 * count as used (ended/revoked/lapsed rows are history); a coach at/over
 * their allotment (unused ≤ 0) can never clear the ≥3 floor, so they are
 * never emailed by construction. An unknown/legacy plan value resolves to 0
 * included seats → never sends (fail-quiet, mirrors getSeatUsage).
 *
 * The platform-admin founder is excluded with the two-signal check
 * (`role='admin'` AND email = ADMIN_EMAIL — inverse of
 * ENGAGEMENT_ELIGIBLE_SQL, same adminEmailBind). Dedup is once-per-calendar-
 * month via notification_log (`reengagement`, subject
 * `coach_seats:<YYYY-MM>:…`) — a double cron run or a mid-month manual
 * invocation can't double-send, and next month is a fresh send. Delivery:
 * `type:"coach_seat_utilization"` through the standard sendQueuedEmail
 * pipeline (USER_DRIP_TYPES — marketing safeguards + product_updates
 * unsubscribe footer; KV send-idempotency marker
 * `email_sent:coach_seat_utilization:<email>:<YYYY-MM>`). Body in
 * lib/email/templates/coach-funnel.ts.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  COACH_SEAT_UTILIZATION_MIN_UNUSED,
  coachSeatUtilizationSubject,
} from "@/lib/email/templates/coach-funnel";
import { COACH_PLAN_BY_KEY } from "@/lib/coach/plans";
import type { CoachSubscriptionPlan } from "@/lib/types/db";
import { adminEmailBind } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-seat-utilization" });

export interface CoachSeatUtilizationEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  ADMIN_EMAIL?: string;
}

const PAGE = 200;

interface Candidate {
  user_id:      string;
  full_name:    string | null;
  plan:         string;
  active_seats: number;
}

/** Current calendar month (UTC) — the once-per-month dedup discriminator. */
function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

async function alreadySentThisMonth(db: D1Database, userId: string, month: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `coach_seats:${month}:%`)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: CoachSeatUtilizationEnv, cursor: string): Promise<Candidate[]> {
  const nowIso = new Date().toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cs.coach_id AS user_id, p.full_name, cs.plan,
              (SELECT COUNT(*) FROM sponsored_seats ss
               WHERE ss.coach_id = cs.coach_id AND ss.status = 'active') AS active_seats
       FROM coach_subscriptions cs
       JOIN profiles p ON p.id = cs.coach_id
       LEFT JOIN notification_preferences np ON np.user_id = cs.coach_id
       WHERE (cs.status = 'active'
              OR (cs.status = 'trialing' AND (cs.trial_ends_at IS NULL OR cs.trial_ends_at > ?)))
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND NOT (p.role = 'admin' AND lower(p.email) = ?)
         AND cs.coach_id > ?
       ORDER BY cs.coach_id
       LIMIT ?`,
    )
    .bind(nowIso, adminEmailBind(env), cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

export async function runCoachSeatUtilizationCron(env: CoachSeatUtilizationEnv): Promise<void> {
  const month = currentMonth();
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        // Unused = plan allotment − active seats, computed here (TS owns the
        // plan table; SQL only counts). Below the floor → no email; at/over
        // allotment is unused ≤ 0, always below the floor.
        const included = COACH_PLAN_BY_KEY[c.plan as CoachSubscriptionPlan]?.includedSponsoredSeats ?? 0;
        const unused = included - c.active_seats;
        if (unused < COACH_SEAT_UTILIZATION_MIN_UNUSED) continue;

        if (await alreadySentThisMonth(env.DB_CORE, c.user_id, month)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:        "coach_seat_utilization",
          userId:      c.user_id,
          firstName,
          unusedSeats: unused,
          plan:        c.plan,
        });

        // Producer-side once-per-month dedup marker, written after the enqueue.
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
            `coach_seats:${month}:${coachSeatUtilizationSubject(unused)}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-coach isolation — one failure never aborts the run; no dedup
        // row was written, so a retry this month can still cover them.
        log.error("coach_seat_util_failed", { userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  log.info("coach_seat_utilization_complete", { month, sent });
}
