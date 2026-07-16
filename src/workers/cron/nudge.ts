/**
 * Weekly mid-month nudge cron — Wednesdays 10:00 UTC.
 *
 * For every eligible user (onboarded, active subscription, nudges_enabled,
 * nudge_frequency != 'off') the PRODUCER fans out weekly regardless of the
 * user's cadence preference; the per-user dedup gate in shouldSend() is what
 * actually throttles volume to match it — >=6 days since the last send for
 * 'weekly', >=13 days for 'biweekly' (COALESCEd to 'weekly' when the
 * notification_preferences row/column is unset — 2026-07-10, previously a
 * hardcoded 6-day threshold gave biweekly subscribers weekly volume).
 * Computes month-to-date budget status and enqueues a coach-toned check-in
 * email via compound-email-queue.
 *
 * The actual Resend send + Resend message_id capture happens inside the
 * email queue consumer — this handler just enqueues + logs intent.
 *
 * AI subject personalization (generateSubject) runs at RENDER time inside
 * the queue consumer, not here (2026-07-16 Workers-AI cost fix) — the
 * producer enqueues the inputs generateSubject needs (firstName, status,
 * aiOk) instead of a pre-generated subject, so a recipient later dropped by
 * the dev-outbound suppression / Resend plan-limit stop / bounce suppression
 * / per-recipient daily cap in sendQueuedEmail never costs a discarded model
 * call. See queue-consumer.ts's `mid_month_nudge` render case.
 */

import type { D1Database, Queue, Ai, KVNamespace } from "@cloudflare/workers-types";
import { signUnsubToken } from "@/lib/unsub-token";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { methodBudget } from "@/lib/budget-methods/headline-budget";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { aiResponseText } from "@/lib/ai/response-text";
import { withAiBudget } from "@/lib/ai/budget";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { scanAndEnqueue, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.nudge" });

export interface NudgeEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  EMAIL_QUEUE:  Queue<unknown>;
  AI:           Ai;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
}

const MODEL = "@cf/meta/llama-3.2-3b-instruct";
/** Producer page size for the eligible-user scan. Per-user work runs in the
 *  fanout consumer, so this only bounds the producer's result-set. */
const SCAN_PAGE = 1_000;
/** A user is "recently active" if any non-revoked session touched the app
 *  within this window. Drives whether the nudge subject is AI-personalized
 *  or templated — see generateSubject(). */
const ACTIVE_WINDOW_DAYS = 30;

/**
 * True if the user has navigated the portal within ACTIVE_WINDOW_DAYS.
 * Reads active_sessions.last_active_at (stamped by middleware, throttled to
 * 1/60s per session) — the live engagement signal. Indexed by
 * idx_active_sessions_user so this is a cheap point lookup.
 */
async function isRecentlyActive(userId: string, env: NudgeEnv): Promise<boolean> {
  const cutoff = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000).toISOString();
  const row = await env.DB_CORE
    .prepare(
      `SELECT 1 FROM active_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND last_active_at >= ?
       LIMIT 1`,
    )
    .bind(userId, cutoff)
    .first<{ 1: number }>();
  return row !== null;
}

type Pace = "ahead" | "on" | "behind";

export interface BudgetStatus {
  method:          BudgetMethod | null;
  daysElapsed:     number;
  totalDays:       number;
  spentCents:      number;
  budgetedCents:   number;
  /** True when budgetedCents is a meaningful figure for this method — drives
   *  whether the copy names a budget at all (vs a spend-only check-in). */
  hasBudget:       boolean;
  /** Method-appropriate noun for the budgeted figure ("budget", "available to
   *  spend", "funded across your envelopes", …). */
  budgetNoun:      string;
  remainingCents:  number;
  pace:            Pace;
}

function paceOf(spent: number, budget: number, daysElapsed: number, totalDays: number): Pace {
  if (budget <= 0 || totalDays <= 0) return "on";
  const spendPct = spent / budget;
  const timePct  = daysElapsed / totalDays;
  if (spendPct < timePct - 0.05) return "ahead";
  if (spendPct > timePct + 0.05) return "behind";
  return "on";
}

async function budgetStatus(userId: string, env: NudgeEnv): Promise<BudgetStatus> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  const totalDays   = monthEnd.getUTCDate();
  const daysElapsed = Math.min(now.getUTCDate(), totalDays);
  const monthStartIso = monthStart.toISOString().slice(0, 10);

  const cenv = env as unknown as CompoundEnv;

  // Budget-judgment spend convention (CLAUDE.md): exclude transfers AND
  // user-flagged one-offs — the same exclusion the budget page / PYF dashboard
  // use, so the nudge's "spent" matches what the user sees on screen.
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers([userId], cenv);
  const spendExcl = budgetSpendExclusionClause(excludedCatIds);

  const [spendRow, setup] = await Promise.all([
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0${spendExcl.sql}`,
      )
      .bind(userId, monthStartIso, ...spendExcl.binds)
      .first<{ total: number }>(),
    dbGetBudgetSetup(cenv.DB_CORE, userId),
  ]);

  const spentCents = spendRow?.total ?? 0;
  const mb = methodBudget(setup);
  return {
    method:         setup?.budgetMethod ?? null,
    daysElapsed,
    totalDays,
    spentCents,
    budgetedCents:  mb.budgetedCents,
    hasBudget:      mb.known,
    budgetNoun:     mb.noun,
    remainingCents: Math.max(mb.budgetedCents - spentCents, 0),
    pace:           mb.known ? paceOf(spentCents, mb.budgetedCents, daysElapsed, totalDays) : "on",
  };
}

function fmt(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

const BANNED_SUBJECTS = /\b(warning|alert|exceeded|overspending|over budget|caution)\b/i;

/** Deterministic, AI-free subject. Used for users who haven't opened the
 *  app recently (no point paying for a personalized subject they likely
 *  won't see) and as the fallback when the model errors. */
function templatedSubject(firstName: string, status: BudgetStatus): string {
  switch (status.pace) {
    case "ahead":  return `You're ahead of pace this month, ${firstName}`;
    case "on":     return `Halfway check-in — you're on track, ${firstName}`;
    case "behind": return `${firstName}, here's your mid-month snapshot`;
  }
}

export async function generateSubject(
  env: NudgeEnv,
  firstName: string,
  status: BudgetStatus,
  useAi: boolean,
): Promise<string> {
  // Activity gate: only spend an AI call personalizing the subject for
  // recently-active users. Inactive users still get the email — just with
  // the templated subject — so we keep the re-engagement touch without
  // paying inference for users who haven't logged in.
  if (!useAi) return templatedSubject(firstName, status);

  const prompt = `Write ONE email subject line (under 60 chars, no emoji, no quotes, no preamble) for a friendly budget check-in. Tone: warm, coach-like. Forbidden words: warning, alert, exceeded, overspending. Recipient name: ${firstName}. Pace: ${status.pace}.`;
  try {
    // Global AI spend circuit breaker (lib/ai/budget.ts) — mirrors the
    // wrapper pattern in lib/coach/session-brief.ts. When the daily cap is
    // exhausted, withAiBudget skips the model call and returns the fallback
    // shape below, which post-processes to an empty `text` and falls through
    // to the same deterministic templatedSubject() used on an outright model
    // failure (the catch block) — budget exhaustion and AI failure share one
    // fallback behavior.
    const out = await withAiBudget<{ response?: unknown }>(
      env,
      "nudge",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 40,
      }, aiRunGatewayOpts("nudge", 60 * 60 * 24)) as Promise<{ response?: unknown }>,
      () => ({}),
    );
    const text = aiResponseText(out).trim().replace(/^["']|["']$/g, "");
    if (text && !BANNED_SUBJECTS.test(text)) return text.slice(0, 70);
  } catch { /* fall through */ }

  return templatedSubject(firstName, status);
}

export function bodyFor(status: BudgetStatus): string {
  const spent    = fmt(status.spentCents);
  const daysLeft = status.totalDays - status.daysElapsed;

  // No single sensible budget figure for this method (custom, or setup not
  // finished) — an honest spend-only check-in beats naming a wrong number.
  if (!status.hasBudget) {
    return `Here's your mid-month snapshot: ${spent} spent so far, with ${daysLeft} days to go. Tap in for the full picture.`;
  }

  const remaining = fmt(status.remainingCents);
  const budgeted  = fmt(status.budgetedCents);
  const noun      = status.budgetNoun;

  switch (status.pace) {
    case "ahead":
      return `Nice and steady this month — you've still got ${remaining} of your ${budgeted} ${noun} with ${daysLeft} days to go. Here's where you stand: ${spent} spent so far.`;
    case "on":
      return `You're right on pace this month — ${spent} spent of your ${budgeted} ${noun}. Keep it up — ${daysLeft} days to go.`;
    case "behind":
      return `This month has been a bit spendy — you've used ${spent} of your ${budgeted} ${noun} with ${daysLeft} days to go. No stress, let's look at where to trim.`;
  }
}

/**
 * Per-user dedup gate — frequency-aware (2026-07-10). The threshold scales
 * with the user's `nudge_frequency` preference (weekly|biweekly|off, COALESCEd
 * to 'weekly' when the notification_preferences row or column is missing,
 * matching the producer's own COALESCE default) so a 'biweekly' subscriber
 * actually gets roughly half the volume instead of the same weekly cadence
 * under a different label. Both facts are read via scalar subqueries (no
 * FROM/GROUP BY) so the query always returns exactly one row regardless of
 * whether the user has ever been nudged or has a notification_preferences row
 * at all. Re-derived from D1 on every call (never cached) — the
 * self-guarding property that lets a queue retry safely re-check instead of
 * double-sending.
 */
export async function shouldSend(userId: string, env: NudgeEnv): Promise<boolean> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT
         (SELECT MAX(sent_at) FROM notification_log
           WHERE user_id = ? AND notification_type = 'mid_month_nudge') AS last_sent,
         COALESCE(
           (SELECT nudge_frequency FROM notification_preferences WHERE user_id = ?),
           'weekly'
         ) AS nudge_frequency`,
    )
    .bind(userId, userId)
    .first<{ last_sent: string | null; nudge_frequency: string }>();
  if (!row?.last_sent) return true;
  const ageDays = (Date.now() - new Date(row.last_sent).getTime()) / 86_400_000;
  const thresholdDays = row.nudge_frequency === "biweekly" ? 13 : 6;
  return ageDays >= thresholdDays;
}

/**
 * Send one user's mid-month nudge. Runs in the fanout consumer (one message
 * per user). Self-guarding: re-checks the frequency-aware dedup threshold
 * (shouldSend) so a queue retry can't double-send.
 *
 * The AI subject call itself does NOT happen here (2026-07-16 Workers-AI
 * cost fix — see the module docstring): this function only computes the
 * cheap inputs generateSubject needs (firstName, status, aiOk) and enqueues
 * them. generateSubject runs at RENDER time in queue-consumer.ts, AFTER the
 * suppression/plan-limit/bounce/daily-cap gates in sendQueuedEmail — so a
 * recipient those gates would have dropped anyway never costs a model call.
 * The AI subject is still gated to recently-active, non-opted-out users
 * (aiOk), so fanning out to the whole base only pays inference for users
 * who'll actually see it.
 */
export async function nudgeOneUser(userId: string, env: NudgeEnv): Promise<void> {
  if (!(await shouldSend(userId, env))) return;

  const profile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ full_name: string | null }>();

  const firstName  = (profile?.full_name?.split(" ")[0] ?? "there").trim() || "there";
  const status     = await budgetStatus(userId, env);

  // No resolvable budget figure (incomplete setup, income not declared, or a
  // method with no single headline number) → skip. A mid-month *budget*
  // check-in with no budget is hollow, and this is what produced the
  // "$X spent out of your $0 budget" emails. The user isn't marked sent, so
  // they're re-evaluated next cycle once they have a real budget.
  if (!status.hasBudget) {
    log.info("nudge_skipped_no_budget", { userId, method: status.method });
    return;
  }

  const active     = await isRecentlyActive(userId, env);
  // AI opt-out (Privacy Policy §9) — opted-out users get the templated subject.
  const aiOk       = active && !(await isAiOptedOut(userId, env));
  const body       = bodyFor(status);
  const unsubToken = await signUnsubToken(userId, "nudge");

  await env.EMAIL_QUEUE.send({
    type: "mid_month_nudge",
    userId,
    firstName,
    status,
    aiOk,
    body,
    unsubToken,
  });

  // The logged subject is the deterministic templated one (no AI call at
  // producer time — the actual sent subject, possibly AI-personalized,
  // isn't known until render time). Mirrors winback.ts, whose
  // notification_log entry is the static per-stage subject rather than the
  // AI-generated day-7 observation.
  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
       VALUES (?, ?, 'mid_month_nudge', ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, new Date().toISOString(), templatedSubject(firstName, status))
    .run();
}

/**
 * Producer: scan every nudge-eligible user (onboarded + active sub + nudges
 * on) and enqueue one `mid_month_nudge` fanout message each. Per-user send
 * happens in the consumer via nudgeOneUser. Opted-out users are filtered here
 * so we never burn a queue message on them.
 *
 * Was an inline `BATCH=200` cursor loop — at >200 nudge-eligible users most
 * never received the weekly check-in. Fanning out restores full coverage.
 */
export async function runNudgeCron(env: NudgeEnv): Promise<void> {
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
           LEFT JOIN notification_preferences np ON np.user_id = p.id
           WHERE p.onboarding_completed_at IS NOT NULL
             AND ${ENGAGEMENT_ELIGIBLE_SQL}
             AND COALESCE(np.nudges_enabled, 1) = 1
             AND COALESCE(np.nudge_frequency, 'weekly') != 'off'
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(adminEmailBind(env), cursor, limit)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => r.user_id);
    },
    (userId) => ({ kind: "mid_month_nudge", userId, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "nudge", enqueued);
  recordCronMetric(env, "nudge", enqueued);
  log.info("enqueued", { count: enqueued });
}
