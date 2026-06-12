/**
 * Weekly mid-month nudge cron — Wednesdays 10:00 UTC.
 *
 * For every eligible user (onboarded, active subscription, nudges_enabled,
 * no nudge sent in the last 6 days) computes their month-to-date budget
 * status and enqueues a coach-toned check-in email via compound-email-queue.
 *
 * The actual Resend send + Resend message_id capture happens inside the
 * email queue consumer — this handler just enqueues + logs intent.
 */

import type { D1Database, Queue, Ai, KVNamespace } from "@cloudflare/workers-types";
import { signUnsubToken } from "@/lib/unsub-token";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { scanAndEnqueue } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.nudge" });

interface NudgeEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  EMAIL_QUEUE:  Queue<unknown>;
  AI:           Ai;
  KV_CACHE?:    KVNamespace;
  FANOUT_QUEUE?: Queue<unknown>;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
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

interface BudgetStatus {
  daysElapsed:     number;
  totalDays:       number;
  spentCents:      number;
  budgetedCents:   number;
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

  const transferIds = await getTransferCategoryIds(userId, env as unknown as CompoundEnv);
  const xSc = transferExclusionClause(transferIds);
  const [spendRow, budgetRow] = await Promise.all([
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(userId, monthStart.toISOString().slice(0, 10), ...xSc.binds)
      .first<{ total: number }>(),
    env.DB_CORE
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM budgets WHERE user_id = ? AND month = ?")
      .bind(userId, monthStart.toISOString().slice(0, 10))
      .first<{ total: number }>(),
  ]);

  const spentCents    = spendRow?.total    ?? 0;
  const budgetedCents = budgetRow?.total   ?? 0;
  return {
    daysElapsed,
    totalDays,
    spentCents,
    budgetedCents,
    remainingCents: Math.max(budgetedCents - spentCents, 0),
    pace:           paceOf(spentCents, budgetedCents, daysElapsed, totalDays),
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

async function generateSubject(
  ai: Ai,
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
    const out = (await ai.run(MODEL, {
      messages:   [{ role: "user", content: prompt }],
      max_tokens: 40,
    }, aiRunGatewayOpts("nudge", 60 * 60 * 24))) as { response?: string };
    const text = (out.response ?? "").trim().replace(/^["']|["']$/g, "");
    if (text && !BANNED_SUBJECTS.test(text)) return text.slice(0, 70);
  } catch { /* fall through */ }

  return templatedSubject(firstName, status);
}

function bodyFor(status: BudgetStatus, _firstName: string): string {
  const remaining = fmt(status.remainingCents);
  const spent     = fmt(status.spentCents);
  const budgeted  = fmt(status.budgetedCents);
  const daysLeft  = status.totalDays - status.daysElapsed;

  switch (status.pace) {
    case "ahead":
      return `Halfway through the month and you've still got ${remaining} in your flex budget. You're on track — here's a look at where you stand: ${spent} of ${budgeted} spent.`;
    case "on":
      return `You're right on pace this month, ${spent} spent out of your ${budgeted} budget. Keep it up — ${daysLeft} days to go.`;
    case "behind":
      return `This month has been a bit spendy — you've used ${spent} of your ${budgeted} budget with ${daysLeft} days to go. No stress, let's look at where to trim.`;
  }
}

async function shouldSend(userId: string, env: NudgeEnv): Promise<boolean> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT MAX(sent_at) AS last_sent FROM notification_log
       WHERE user_id = ? AND notification_type = 'mid_month_nudge'`,
    )
    .bind(userId)
    .first<{ last_sent: string | null }>();
  if (!row?.last_sent) return true;
  const ageDays = (Date.now() - new Date(row.last_sent).getTime()) / 86_400_000;
  return ageDays >= 6;
}

/**
 * Send one user's mid-month nudge. Runs in the fanout consumer (one message
 * per user). Self-guarding: re-checks the 6-day dedup so a queue retry can't
 * double-send. The AI subject is still gated to recently-active users, so
 * fanning out to the whole base only pays inference for users who'll see it.
 */
export async function nudgeOneUser(userId: string, env: NudgeEnv): Promise<void> {
  if (!(await shouldSend(userId, env))) return;

  const profile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ full_name: string | null }>();

  const firstName  = (profile?.full_name?.split(" ")[0] ?? "there").trim() || "there";
  const status     = await budgetStatus(userId, env);
  const active     = await isRecentlyActive(userId, env);
  // AI opt-out (Privacy Policy §9) — opted-out users get the templated subject.
  const aiOk       = active && !(await isAiOptedOut(userId, env));
  const subject    = await generateSubject(env.AI, firstName, status, aiOk);
  const body       = bodyFor(status, firstName);
  const unsubToken = await signUnsubToken(userId, "nudge");

  await env.EMAIL_QUEUE.send({
    type:   "mid_month_nudge",
    userId,
    subject,
    body,
    unsubToken,
  });

  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
       VALUES (?, ?, 'mid_month_nudge', ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, new Date().toISOString(), subject)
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
           JOIN subscriptions s ON s.user_id = p.id
           WHERE p.onboarding_completed_at IS NOT NULL
             AND s.status IN ('active','trialing')
             AND COALESCE(np.nudges_enabled, 1) = 1
             AND COALESCE(np.nudge_frequency, 'weekly') != 'off'
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(cursor, limit)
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
