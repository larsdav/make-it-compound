/**
 * Coach onboarding drip (day 1/3/7 after the coach's subscription lands —
 * the activation-drip twin for the B2B side).
 *
 * Runs daily from the 09:00 UTC dispatcher (queue-consumer.ts). Anchor is
 * coach_subscriptions.created_at — the row is written by the Paddle webhook
 * the moment an approved coach picks a plan (trial starts, access opens), so
 * "subscription became active" and row creation coincide; the scan requires
 * the sub to STILL be live (status IN trialing/active) so a coach who
 * cancels mid-sequence drops out for free.
 *
 *   • Day 1 → "Invite your first client" — deep link to /coach/invite,
 *             names the plan's included sponsored seats. SKIPPED when the
 *             coach already has a client connection (pending/active) or has
 *             ever sent a client invitation — the nudge would be irrelevant.
 *   • Day 3 → "Make Compound yours" — default budget method for everyone;
 *             white-label branding paragraph only on Pro. SKIPPED when
 *             branding is configured (brand_logo_r2_key / brand_tagline) or
 *             the coach has touched methodology settings (coach_settings
 *             updated_at > created_at — the approval flow SEEDS the row with
 *             equal timestamps, so a bare seeded row does not count as
 *             "configured").
 *   • Day 7 → founder note offering a 15-minute walkthrough — reply-driven,
 *             `reply_to` admin, from "David at Make It Compound" (the
 *             consumer applies the same treatment as activation day 7).
 *
 * STOP condition (whole sequence): ≥1 ACTIVE client connection AND
 * (branding configured OR method configured) — the coach is launched; the
 * scan excludes them entirely. The platform-admin founder is excluded with
 * the two-signal check (`role='admin'` AND email = ADMIN_EMAIL — the inverse
 * of ENGAGEMENT_ELIGIBLE_SQL, same adminEmailBind; never role alone).
 *
 * Windows carry tolerance (activation-drip property): each step selects subs
 * aged [offset, offset + COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS) days, so a
 * missed cron day stretches the sequence instead of dropping the cohort, and
 * the half-open windows never overlap — one run sends at most one step per
 * coach. Dedup mirrors winback/activation — notification_log rows typed
 * `reengagement` with email_subject `coach_onboarding:<step>:…` make each
 * step once-per-coach-ever and cover a double cron run. A SKIPPED step
 * writes no dedup row — skipping is stateless and re-evaluated next run.
 *
 * Delivery flows through the standard sendQueuedEmail pipeline
 * (type:"coach_onboarding" via USER_DRIP_TYPES), inheriting
 * suppressOutboundMessaging, bounce suppression, the Resend plan-limit gate,
 * the per-recipient daily cap, the profiles product_updates unsubscribe
 * footer, and the provider-agnostic KV send-idempotency marker
 * (`email_sent:coach_onboarding:<email>:<step>`). Bodies live in
 * lib/email/templates/coach-funnel.ts.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  COACH_ONBOARDING_STEPS,
  COACH_ONBOARDING_STEP_OFFSET_DAYS,
  COACH_ONBOARDING_STEP_SUBJECTS,
  type CoachOnboardingStep,
} from "@/lib/email/templates/coach-funnel";
import { adminEmailBind } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-onboarding-drip" });

export interface CoachOnboardingDripEnv {
  DB_CORE:     D1Database;
  /** client_invitations lives in compound-sessions — probed per-candidate
   *  for the day-1 "already invited someone" skip. */
  DB_SESSIONS: D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  ADMIN_EMAIL?: string;
}

/**
 * Days past a step's offset during which the step still sends (subs aged
 * [offset, offset + tolerance) match). 2 keeps day_1 [1,3) contiguous with
 * day_3 [3,5) and all windows non-overlapping (activation-drip property):
 * a missed cron day stretches the sequence rather than skipping a step.
 */
export const COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS = 2;

const PAGE = 200;
const DAY_MS = 86_400_000;

interface Candidate {
  user_id:        string;
  full_name:      string | null;
  plan:           string;
  /** 1 when the coach has a pending/active coach_connections row. */
  has_connection: number;
  /** 1 when brand logo/tagline set OR coach_settings touched post-seed. */
  customized:     number;
}

async function alreadySent(db: D1Database, userId: string, step: CoachOnboardingStep): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `coach_onboarding:${step}:%`)
    .first<{ hit: number }>();
  return !!row;
}

/** Day-1 skip half two: the coach has ever SENT a client invitation (any
 *  status — even an expired invite means they know the flow). Lives in
 *  compound-sessions, so it's a per-candidate probe, not a scan JOIN. */
async function hasSentInvite(db: D1Database, coachId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS hit FROM client_invitations WHERE coach_id = ? LIMIT 1")
    .bind(coachId)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(
  env: CoachOnboardingDripEnv,
  step: CoachOnboardingStep,
  cursor: string,
): Promise<Candidate[]> {
  // Half-open subscription-age window for this step: sub age in
  // [offset, offset + tolerance) days → created_at in (oldest, newest].
  const now = Date.now();
  const newestIso = new Date(now - COACH_ONBOARDING_STEP_OFFSET_DAYS[step] * DAY_MS).toISOString();
  const oldestIso = new Date(
    now - (COACH_ONBOARDING_STEP_OFFSET_DAYS[step] + COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS) * DAY_MS,
  ).toISOString();

  // "customized" = branding set (Pro white-label) OR methodology touched.
  // coach_settings is SEEDED at approval with created_at == updated_at
  // (ON CONFLICT DO NOTHING), and dbUpsertCoachSettings bumps updated_at on
  // every real save — so updated_at > created_at is "the coach configured
  // it", never the seed. The stop clause drops fully-launched coaches
  // (active client AND customized) out of the whole sequence.
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cs.coach_id AS user_id, p.full_name, cs.plan,
              EXISTS (
                SELECT 1 FROM coach_connections cc
                WHERE cc.coach_id = cs.coach_id AND cc.status IN ('pending','active')
              ) AS has_connection,
              (CASE WHEN cp.brand_logo_r2_key IS NOT NULL
                      OR cp.brand_tagline IS NOT NULL
                      OR (st.coach_id IS NOT NULL AND st.updated_at > st.created_at)
                    THEN 1 ELSE 0 END) AS customized
       FROM coach_subscriptions cs
       JOIN profiles p        ON p.id  = cs.coach_id
       JOIN coach_profiles cp ON cp.id = cs.coach_id
       LEFT JOIN notification_preferences np ON np.user_id = cs.coach_id
       LEFT JOIN coach_settings st           ON st.coach_id = cs.coach_id
       WHERE cs.status IN ('trialing','active')
         AND cs.created_at > ? AND cs.created_at <= ?
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND NOT (p.role = 'admin' AND lower(p.email) = ?)
         AND NOT (
           EXISTS (
             SELECT 1 FROM coach_connections ac
             WHERE ac.coach_id = cs.coach_id AND ac.status = 'active'
           )
           AND (cp.brand_logo_r2_key IS NOT NULL
                OR cp.brand_tagline IS NOT NULL
                OR (st.coach_id IS NOT NULL AND st.updated_at > st.created_at))
         )
         AND cs.coach_id > ?
       ORDER BY cs.coach_id
       LIMIT ?`,
    )
    .bind(oldestIso, newestIso, adminEmailBind(env), cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

async function sendStep(env: CoachOnboardingDripEnv, step: CoachOnboardingStep): Promise<number> {
  // Keyset-paginate by coach id until a short page (winback pattern).
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, step, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        // Step-level skip-when-done — the action already happened, so the
        // nudge would be irrelevant. No dedup row is written for a skip:
        // it is stateless and re-evaluated on every run in the window.
        if (step === "day_1" && (c.has_connection === 1 || (await hasSentInvite(env.DB_SESSIONS, c.user_id)))) continue;
        if (step === "day_3" && c.customized === 1) continue;

        if (await alreadySent(env.DB_CORE, c.user_id, step)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "coach_onboarding",
          step,
          userId:    c.user_id,
          firstName,
          plan:      c.plan,
        });

        // Producer-side dedup marker (mirrors winback/activation): written
        // after a successful enqueue; the queue's KV idempotency covers
        // delivery retries.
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
            `coach_onboarding:${step}:${COACH_ONBOARDING_STEP_SUBJECTS[step]}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-coach isolation — one failure never aborts the stage. The
        // dedup row was not written, so the tolerance window retries tomorrow.
        log.error("coach_step_failed", { step, userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  return sent;
}

export async function runCoachOnboardingDripCron(env: CoachOnboardingDripEnv): Promise<void> {
  const [d1, d3, d7] = await Promise.all(
    COACH_ONBOARDING_STEPS.map((step) => sendStep(env, step)),
  );
  log.info("coach_onboarding_drip_complete", { day_1: d1, day_3: d3, day_7: d7 });
}
