/**
 * Post-cancellation re-engagement email sequence (Gap 5).
 *
 * Runs daily from the 09:00 UTC dispatcher (see queue-consumer.ts). Targets
 * PAID consumer subscriptions that were cancelled (billing_subscription_ref
 * IS NOT NULL — trial lapses already get the trial day-7 email) and are
 * still cancelled:
 *
 *   • Day 1  → "Your Compound setup is saved" (the key retention hook,
 *               stated once, no guilt)
 *   • Day 7  → AI-personalized check-in: one specific, positive observation
 *               about the budget they left behind (from the cancelled
 *               budget_setup row's method_data — no Plaid fetch, the Items
 *               are revoked). Falls back to a generic check-in when the AI
 *               call fails or the user opted out of AI processing.
 *   • Day 30 → "Still here if you need us" — brief, warm, final. After this
 *               the user leaves the sequence entirely.
 *
 * Suppression comes free from the candidate scan:
 *   • Resubscribed → subscriptions.status flips off `cancelled` and the user
 *     drops out before day 7 / day 30 send.
 *   • Unsubscribed → notification_preferences.product_updates_enabled = 0
 *     (set by the one-click List-Unsubscribe endpoint) excludes them.
 *   • Household members covered by their owner's live subscription and
 *     accounts scheduled for deletion are excluded as before.
 *
 * Same exact-date window as the trial sequence: a missed cron day skips that
 * cohort rather than double-sending. Dedup mirrors trial-emails —
 * notification_log rows typed `reengagement` with email_subject
 * `winback:<stage>:…`.
 *
 * Day-7 AI generation (generateDay7Observation) runs at RENDER time inside
 * the queue consumer, not here (2026-07-16 Workers-AI cost fix): this
 * producer only flags `pendingObservation` on the enqueued message, so a
 * recipient later dropped by the dev-outbound suppression / Resend
 * plan-limit stop / bounce suppression / per-recipient daily cap in
 * sendQueuedEmail never costs a discarded model call. Side effect: this also
 * decouples the model call from the `EMAIL_QUEUE.send` → notification_log
 * INSERT ordering below, so a notification_log write failure between those
 * two statements can no longer trigger a second model call on a retried
 * pass. See queue-consumer.ts's `winback` render case.
 */

import type { Ai, D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import { dispatchPushIfTokens } from "@/lib/notifications/push";
import { withAiBudget } from "@/lib/ai/budget";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { aiResponseText } from "@/lib/ai/response-text";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.winback" });

export interface WinbackEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  AI:          Ai;
  /** Global AI-spend circuit breaker (lib/ai/budget.ts) — optional so the
   *  breaker fails open (never blocks a send) if the binding is ever missing. */
  KV_CACHE?:   KVNamespace;
  /** Optional — native push complement no-ops without it (set the secret on
   *  the CONSUMER worker to enable the day-1/day-7 winback push). */
  FCM_SERVICE_ACCOUNT_JSON?: string;
}

type Stage = "day_1" | "day_7" | "day_30";

const STAGE_OFFSET_DAYS: Record<Stage, number> = {
  day_1:  1,
  day_7:  7,
  day_30: 30,
};

const STAGE_SUBJECT: Record<Stage, string> = {
  day_1:  "Your Compound setup is saved",
  day_7:  "Quick check-in from Compound",
  day_30: "Still here if you need us",
};

interface Candidate {
  user_id:            string;
  full_name:          string | null;
  last_active_method: string | null;
  ai_opt_out:         number;
}

const PAGE = 500;

const AI_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

async function alreadySent(db: D1Database, userId: string, stage: Stage): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `winback:${stage}:%`)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: WinbackEnv, stage: Stage, cursor: string): Promise<Candidate[]> {
  const target = new Date();
  target.setUTCDate(target.getUTCDate() - STAGE_OFFSET_DAYS[stage]);
  const yyyy_mm_dd = target.toISOString().slice(0, 10);

  const nowIso = new Date().toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT s.user_id, p.full_name, p.last_active_method, p.ai_opt_out
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       LEFT JOIN notification_preferences np ON np.user_id = s.user_id
       LEFT JOIN households h ON h.id = p.household_id AND h.owner_id <> p.id
       LEFT JOIN subscriptions os ON os.user_id = h.owner_id
       WHERE s.status = 'cancelled'
         AND s.billing_subscription_ref IS NOT NULL
         AND s.cancelled_at LIKE ?
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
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

/**
 * Day-7 personalization: ONE specific, positive observation about the budget
 * the user left behind, generated from the cancelled setup row's stored
 * method_data only (Plaid is revoked — there is nothing fresh to fetch).
 * Returns null on any failure or thin data; the email then falls back to the
 * generic setup-save copy. Never called for AI-opted-out users.
 *
 * Called from queue-consumer.ts's `winback` render case (2026-07-16), not
 * from the producer below — see the module docstring.
 */
export async function generateDay7Observation(env: WinbackEnv, userId: string): Promise<string | null> {
  try {
    const setup = await env.DB_CORE
      .prepare(
        `SELECT budget_method, method_data, monthly_income_cents FROM budget_setup
         WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NOT NULL LIMIT 1`,
      )
      .bind(userId)
      .first<{ budget_method: string; method_data: string | null; monthly_income_cents: number | null }>();
    if (!setup?.method_data || setup.method_data === "{}") return null;

    // Cap the JSON we feed the model — method_data is small by design, but a
    // custom snapshot can be a few KB.
    const dataSnippet = setup.method_data.slice(0, 4_000);

    const out = await withAiBudget(
      env,
      "winback_day7",
      () => env.AI.run(AI_MODEL, {
        messages: [
          {
            role: "system",
            content:
              "You write one warm, specific, positive sentence about a person's saved budget for a check-in email. " +
              "Use ONLY facts present in the JSON. Mention one concrete number or named item (a fund, a category, a target) " +
              "framed as progress they made. Amounts in the JSON are integer cents — convert to dollars. " +
              "No greeting, no sign-off, no advice, no second sentence. If the data is too thin to say anything specific, reply exactly: NONE",
          },
          {
            role: "user",
            content: `Budget method: ${setup.budget_method}\nMonthly income cents: ${setup.monthly_income_cents ?? "unknown"}\nSetup data JSON: ${dataSnippet}`,
          },
        ],
        max_tokens: 120,
      }, aiRunGatewayOpts("winback_day7", 86400)) as Promise<{ response?: unknown }>,
      () => ({ response: undefined }),
    );

    const text = aiResponseText(out).trim();
    if (!text || /^NONE\b/i.test(text) || text.length < 20 || text.length > 300) return null;
    return text;
  } catch (err) {
    log.warn("day7_observation_failed", { userId, err });
    return null;
  }
}

async function sendStage(env: WinbackEnv, stage: Stage): Promise<number> {
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, stage, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id, stage)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        // Day-7 AI personalization moved to RENDER time (2026-07-16, see the
        // module docstring) — gated here only on the AI opt-out flag
        // (lib/ai/opt-out.ts contract: opted-out users' data never enters a
        // prompt). `pendingObservation` tells the render case to call
        // generateDay7Observation AFTER the send-time suppression gates;
        // this producer never calls the model itself.
        const pendingObservation = stage === "day_7" && c.ai_opt_out !== 1;

        await env.EMAIL_QUEUE.send({
          type:    "winback",
          stage,
          userId:  c.user_id,
          firstName,
          subject: STAGE_SUBJECT[stage],
          ...(pendingObservation ? { pendingObservation: true } : {}),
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
            `winback:${stage}:${STAGE_SUBJECT[stage]}`,
          )
          .run();

        // Native-push complement (Gap 12) for users who still have the app
        // installed: day 1 + day 7 only (a day-30 push reads as spam), no-op
        // without device tokens / the FCM secret — the email is the durable
        // channel; the push is best-effort and never re-tried. Dedup comes
        // free: notification_log already guarantees one pass per
        // (user, stage). Day 7 no longer reuses the AI observation as the
        // push body (2026-07-16) — the observation is now generated at email
        // render time, in a different worker invocation than this push
        // dispatch, so it isn't available here; a second model call just to
        // personalize the push would reintroduce the cost issue this fix
        // removes, so the push always uses the generic fallback line.
        if (stage !== "day_30") {
          await dispatchPushIfTokens(
            c.user_id,
            {
              title: STAGE_SUBJECT[stage],
              body:
                stage === "day_1"
                  ? "Your Compound setup is saved — come back anytime."
                  : "Your budget is saved and ready whenever you are.",
              data:        { type: "reengagement" },
              collapseKey: "reengagement",
              channelId:   "account",
            },
            env,
          ).catch((err) => log.warn("push_failed", { stage, userId: c.user_id, err }));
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

export async function runWinbackCron(env: WinbackEnv): Promise<void> {
  const [d1, d7, d30] = await Promise.all([
    sendStage(env, "day_1"),
    sendStage(env, "day_7"),
    sendStage(env, "day_30"),
  ]);
  log.info("winback_complete", { day_1: d1, day_7: d7, day_30: d30 });
}
