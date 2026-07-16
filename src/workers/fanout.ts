/**
 * Per-user fanout queue consumer.
 *
 * Replaces the daily-cron's sequential `for (user of LIMIT 500) { work }`
 * inner loops with one message per user, processed across many parallel
 * batches. CF Queues handles retries / DLQ; this handler just dispatches
 * by `kind` and runs the unit of work for one user.
 *
 * Add a new kind: extend FanoutQueueMessage in schemas/domain/fanout-queue.ts
 * AND add a case below. Keep each handler small — single-message CPU
 * budget is the consumer worker's 10s cap minus dispatch overhead.
 */

import type { MessageBatch } from "@cloudflare/workers-types";
import type { FanoutQueueMessage } from "@/schemas/domain/fanout-queue";
import type { RecurringBill } from "@/lib/recurring";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "fanout" });

// Locally-typed env shape — narrow what we actually touch.
interface FanoutEnv {
  DB_CORE:    import("@cloudflare/workers-types").D1Database;
  DB_LEDGER:  import("@cloudflare/workers-types").D1Database;
  DB_NOTIFS:  import("@cloudflare/workers-types").D1Database;
  KV_CACHE:   import("@cloudflare/workers-types").KVNamespace;
  RESEND_API_KEY?: string;
  // Push delivery for proactive bill reminders (live DO + Web Push).
  NOTIFICATION_HUB: import("@cloudflare/workers-types").DurableObjectNamespace;
  VAPID_PUBLIC_KEY?:  string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?:     string;
  ADMIN_ALERT_EMAIL?: string;
  // Bindings used by the per-user cron handlers (weekly_score / mid_month_nudge
  // / monthly_report) fanned out from the once-per-period producers. The
  // consumer worker passes its full env, so these are always present at runtime.
  DB_AUDIT:    import("@cloudflare/workers-types").D1Database;
  DB_SESSIONS: import("@cloudflare/workers-types").D1Database;
  AI:          import("@cloudflare/workers-types").Ai;
  R2:          import("@cloudflare/workers-types").R2Bucket;
  EMAIL_QUEUE: import("@cloudflare/workers-types").Queue<unknown>;
  FANOUT_QUEUE: import("@cloudflare/workers-types").Queue<unknown>;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Used by the coach_session_brief handler (meeting-cadence.ts) to build
   *  the coach-dashboard deep link. Falls back to the prod origin. */
  NEXT_PUBLIC_SITE_URL?: string;
}

export async function handleFanoutBatch(
  batch: MessageBatch<FanoutQueueMessage>,
  env:   FanoutEnv,
): Promise<void> {
  // Process the whole batch in parallel — each message is independent.
  // CF acks individually, so a per-message failure retries just that one.
  await Promise.all(
    batch.messages.map(async (m) => {
      try {
        await dispatchFanout(m.body, env);
        m.ack();
        writeMetric(env, "fanout.processed", { label1: m.body.kind });
      } catch (err) {
        log.error("dispatch_failed", { kind: m.body.kind, err });
        m.retry();
        writeMetric(env, "fanout.failed", { label1: m.body.kind });
      }
    }),
  );
}

async function dispatchFanout(msg: FanoutQueueMessage, env: FanoutEnv): Promise<void> {
  switch (msg.kind) {
    case "bill_reminders":
      return runBillReminders(msg.userId, msg.runDate, env);
    case "transfer_pairing":
      return runTransferPairing(msg.userId, env);
    case "coach_activation_reminder":
      return runCoachActivationReminder(msg.coachId, msg.runDate, env);
    case "weekly_score": {
      const { scoreOneUser } = await import("./cron/weekly-score");
      return scoreOneUser(
        msg.userId,
        msg.scoreDate,
        env as unknown as Parameters<typeof scoreOneUser>[2],
      );
    }
    case "mid_month_nudge": {
      const { nudgeOneUser } = await import("./cron/nudge");
      return nudgeOneUser(
        msg.userId,
        env as unknown as Parameters<typeof nudgeOneUser>[1],
      );
    }
    case "monthly_report": {
      const { reportOneUser } = await import("./cron/monthly-report");
      return reportOneUser(
        msg.userId,
        msg.monthKey,
        env as unknown as Parameters<typeof reportOneUser>[2],
      );
    }
    case "weekly_win": {
      const { winOneUser } = await import("./cron/wins");
      return winOneUser(
        msg.userId,
        msg.weekStart,
        env as unknown as Parameters<typeof winOneUser>[2],
      );
    }
    case "weekly_digest": {
      const { digestOneUser } = await import("./cron/weekly-digest");
      return digestOneUser(
        msg.userId,
        msg.runDate,
        env as unknown as Parameters<typeof digestOneUser>[2],
      );
    }
    case "daily_safe_to_spend": {
      const { dailySafeToSpendOneUser } = await import("./cron/daily-safe-to-spend");
      return dailySafeToSpendOneUser(
        msg.userId,
        msg.runDate,
        env as unknown as Parameters<typeof dailySafeToSpendOneUser>[2],
      );
    }
    // ── Converted from inline-scan crons (2026-07-10 perf audit) ────────────
    case "net_worth_milestone": {
      const { netWorthMilestoneOneUser } = await import("./cron/net-worth-milestones");
      return netWorthMilestoneOneUser(
        msg.userId,
        env as unknown as Parameters<typeof netWorthMilestoneOneUser>[1],
      );
    }
    case "wrapped": {
      const { wrappedOneUser } = await import("./cron/wrapped");
      return wrappedOneUser(
        msg.userId,
        msg.year,
        env as unknown as Parameters<typeof wrappedOneUser>[2],
      );
    }
    case "plus_upsell": {
      const { plusUpsellOneUser } = await import("./cron/plus-upsell");
      return plusUpsellOneUser(
        msg.userId,
        env as unknown as Parameters<typeof plusUpsellOneUser>[1],
      );
    }
    case "annual_switch": {
      const { annualSwitchOneUser } = await import("./cron/annual-switch");
      return annualSwitchOneUser(
        msg.userId,
        env as unknown as Parameters<typeof annualSwitchOneUser>[1],
      );
    }
    case "coach_session_brief": {
      const { sendCoachSessionBriefForCadence } = await import("./cron/meeting-cadence");
      return sendCoachSessionBriefForCadence(
        msg.cadenceId,
        env as unknown as Parameters<typeof sendCoachSessionBriefForCadence>[1],
      );
    }
    case "receipt_extract": {
      // Never m.retry() a receipt: the runner writes a terminal status on
      // every internal failure, so a throw here would re-run a completed
      // extraction. Swallowing is correct — the UI's re-scan button is the
      // retry path.
      const { runReceiptExtraction } = await import("@/lib/transactions/receipt-extract");
      const { extractPdfTextLines } = await import("./pdf-text");
      await runReceiptExtraction(
        env as unknown as Parameters<typeof runReceiptExtraction>[0],
        {
          attachmentId: msg.attachmentId,
          r2Key:        msg.r2Key,
          contentType:  msg.contentType,
          uploaderId:   msg.uploaderId,
          txnOwnerId:   msg.txnOwnerId,
          categories:   msg.categories,
          table:        msg.table,
          extractPdfTextLocal: extractPdfTextLines,
        },
      ).catch((err) => log.error("receipt_extract_failed", { attachmentId: msg.attachmentId, err }));
      return;
    }
  }
}

// ── bill_reminders ─────────────────────────────────────────────────────────
//
// Lifted from runDailyCron.notifyUpcomingBills, scoped to one user. Idempotent
// via deterministic notification id + INSERT OR IGNORE.

const BILL_NOTIFY_LOOKAHEAD = 3;

const MS_PER_DAY = 86_400_000;

/** Whole UTC days from `aIso` to `bIso` (both YYYY-MM-DD). */
function daysBetweenIso(aIso: string, bIso: string): number {
  const a = Date.parse(`${aIso}T00:00:00Z`);
  const b = Date.parse(`${bIso}T00:00:00Z`);
  return Math.round((b - a) / MS_PER_DAY);
}

/** Number of days in a UTC month (monthIdx is 0-based). */
function daysInMonthUtc(year: number, monthIdx: number): number {
  return new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
}

/**
 * Project a bill's next expected charge date (YYYY-MM-DD) on or after `todayIso`,
 * or null if it's stale / unprojectable. Handles BOTH cadences:
 *   • sub-monthly (frequencyDays = 7/14): step from `lastDate` by the cadence.
 *   • monthly+ (frequencyMonths ≥ 1): charge on `typicalDay`, aligned to
 *     `anchorMonth` so quarterly/annual bills land on the correct months.
 *
 * Replaces the old `typicalDay >= today && typicalDay <= today+3 &&
 * frequencyMonths === 1` filter, which (a) never wrapped past month-end so a
 * bill due on the 1st–2nd was skipped when run on the 30th/31st, and (b) gave
 * weekly/biweekly/quarterly/annual bills no reminder at all.
 */
export function nextBillOccurrence(bill: RecurringBill, todayIso: string): string | null {
  if (bill.stale) return null;
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  if (Number.isNaN(todayMs)) return null;

  // Sub-monthly: advance from the last observed charge by the day cadence.
  if (bill.frequencyDays && bill.frequencyDays > 0) {
    const lastMs = Date.parse(`${bill.lastDate}T00:00:00Z`);
    if (Number.isNaN(lastMs)) return null;
    const stepMs = bill.frequencyDays * MS_PER_DAY;
    let next = lastMs;
    if (next < todayMs) {
      const missed = Math.ceil((todayMs - next) / stepMs);
      next += missed * stepMs;
    }
    return new Date(next).toISOString().slice(0, 10);
  }

  // Monthly+ : `typicalDay` every `months` months, aligned to the anchor month.
  const months = bill.frequencyMonths > 0 ? bill.frequencyMonths : 1;
  const [ay, am] = bill.anchorMonth.split("-").map(Number);
  if (!ay || !am) return null;
  const anchorIdx  = ay * 12 + (am - 1);
  const [ty, tm]   = todayIso.split("-").map(Number);
  if (!ty || !tm) return null;
  const todayDay   = Number(todayIso.slice(8, 10));
  const currentIdx = ty * 12 + (tm - 1);
  // One full cadence ahead covers every case (current month + `months` ahead).
  for (let i = 0; i <= months; i++) {
    const idx = currentIdx + i;
    if ((((idx - anchorIdx) % months) + months) % months !== 0) continue; // off-cadence month
    const year     = Math.floor(idx / 12);
    const monthIdx = idx % 12;
    const day      = Math.min(bill.typicalDay, daysInMonthUtc(year, monthIdx));
    // Current month only counts if the day hasn't already passed.
    if (i === 0 && day < todayDay) continue;
    return `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  return null;
}

async function runBillReminders(userId: string, runDate: string, env: FanoutEnv): Promise<void> {
  // Respect the user's bill-reminder opt-out. These rows are written directly
  // to DB_NOTIFS (not via notify(), whose `system`-type gate is always-on),
  // so the check lives here against the dedicated column.
  const { getNotificationPrefs } = await import("@/lib/notification-prefs");
  const prefs = await getNotificationPrefs(env.DB_CORE, userId);
  if (!prefs.emailBillRemindersEnabled) return;

  // Use the cached wrapper, not the raw compute: the daily run already pays
  // the CPU for the 6-month recurring scan, so persisting it into KV (25h
  // TTL) means the user's next /app/bills + dashboard render is a cache hit
  // instead of re-running the 2000-row scan + per-row merchant-normalize
  // regex on the CPU-bound worker. Profiling (workersInvocationsAdaptive)
  // showed wall≈CPU at every percentile — this scan is real render CPU, not
  // I/O wait, so moving it off the request path is the actual win.
  const { getRecurringBillsForUser, getRecurringForUser } = await import("@/lib/recurring");

  const bills = await getRecurringBillsForUser(
    userId,
    env as unknown as Parameters<typeof getRecurringBillsForUser>[1],
  );

  // Warm the dashboard's separate 3-month "Due this month" cache key too
  // (recurring:* — distinct from bills:*). Best-effort; a failure here must
  // not block the reminder write below.
  await getRecurringForUser(
    userId,
    env as unknown as Parameters<typeof getRecurringForUser>[1],
  ).catch(() => undefined);

  const todayIso = new Date(runDate).toISOString().slice(0, 10);

  // Project each bill's next charge and keep the ones landing within the
  // lookahead window — correctly handling month-end wraparound and every
  // cadence (see nextBillOccurrence).
  const due = bills
    .map((bill) => ({ bill, dueIso: nextBillOccurrence(bill, todayIso) }))
    .filter((x): x is { bill: RecurringBill; dueIso: string } => {
      if (!x.dueIso) return false;
      const days = daysBetweenIso(todayIso, x.dueIso);
      if (days < 0 || days > BILL_NOTIFY_LOOKAHEAD) return false;
      // Already charged this month → skip a same-month reminder.
      if (x.bill.seenThisMonth && x.dueIso.slice(0, 7) === todayIso.slice(0, 7)) return false;
      return true;
    });
  if (due.length === 0) return;

  for (const { bill, dueIso } of due) {
    const dueMonth = dueIso.slice(0, 7);
    const dueDay   = Number(dueIso.slice(8, 10));
    // Dedupe on the DUE month (not the run month) so a reminder fired late on
    // May 31 for a June 2 charge collapses with the one that would fire June 1.
    const idSeed = `${userId}|${dueMonth}|${bill.merchant}`;
    const idHash = await hashId(idSeed);
    const id     = `bill_due_${idHash}`;
    const title  = `Bill coming up: ${bill.merchant}`;
    const body   = `${bill.merchant} (≈ $${(bill.typicalCents / 100).toFixed(2)}) is expected around day ${dueDay}.`;
    const ins = await env.DB_NOTIFS
      .prepare(
        `INSERT OR IGNORE INTO notifications
           (id, user_id, type, title, body, action_url, metadata)
         VALUES (?, ?, 'system', ?, ?, '/app/bills', ?)`,
      )
      .bind(
        id, userId,
        title,
        body,
        JSON.stringify({ subtype: "bill_due", merchant: bill.merchant, month: dueMonth, due_date: dueIso, typical_day: bill.typicalDay }),
      )
      .run();

    // Only deliver (live DO + Web Push) when this is a NEW row — INSERT OR
    // IGNORE returns 0 changes on a re-run within the same month, so reminders
    // never re-push. Best-effort: a push failure must not abort the loop.
    if ((ins.meta?.changes ?? 0) > 0) {
      const { deliverNotification } = await import("./push-delivery");
      await deliverNotification(env, userId, {
        id, type: "system", title, body, actionUrl: "/app/bills",
      }).catch(() => undefined);
    }
  }
}

// ── transfer_pairing ───────────────────────────────────────────────────────
//
// One user's pairing pass over the last 14 days of transactions. Pulled from
// runDailyCron.retryTransferPairing.

async function runTransferPairing(userId: string, env: FanoutEnv): Promise<void> {
  // The producer scans `transactions` in DB_LEDGER, a separate D1 DB from
  // `profiles`/`categories` (DB_CORE) — account deletion can't FK-cascade
  // across databases, so an orphaned user (profile gone, ledger rows linger)
  // can surface here. ensureSystemCategories would then fail the
  // categories→profiles FK and the message would retry forever into the DLQ.
  // Skip orphans instead.
  const profile = await env.DB_CORE
    .prepare("SELECT 1 FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first();
  if (!profile) {
    log.info("transfer_pairing_skipped_orphan", { userId });
    return;
  }
  const { runPairingForUser } = await import("@/lib/plaid/sync");
  try {
    await runPairingForUser(userId, env as unknown as Parameters<typeof runPairingForUser>[1]);
  } catch (err) {
    // The pre-check above reads DB_CORE, which can serve a STALE replica that
    // still shows a just-deleted profile; the categories→profiles INSERT then
    // hits the primary and fails the FK. This is the same orphan case — ack and
    // move on instead of retrying forever into the DLQ. Re-throw anything else.
    if (err instanceof Error && /FOREIGN KEY constraint failed/i.test(err.message)) {
      log.info("transfer_pairing_skipped_orphan_race", { userId });
      return;
    }
    throw err;
  }
}

// ── coach_activation_reminder ──────────────────────────────────────────────
//
// Per-coach activation nudge. Dedup via KV — one reminder per coach, ever.

async function runCoachActivationReminder(
  coachId: string,
  _runDate: string,
  env: FanoutEnv,
): Promise<void> {
  const dedupKey = `coach:activation_reminder:${coachId}`;
  const already  = await env.KV_CACHE.get(dedupKey);
  if (already) return;

  const row = await env.DB_CORE
    .prepare(
      `SELECT cp.id, cp.display_name, cp.approved_at, cp.email, p.full_name
         FROM coach_profiles cp
         LEFT JOIN profiles p ON p.id = cp.id
        WHERE cp.id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<{ id: string; display_name: string; approved_at: string | null; email: string | null; full_name: string | null }>();
  if (!row || !row.approved_at) return;

  let email = row.email;
  if (!email) {
    // Fallback for pre-0048 rows. Lazy-import the admin client.
    const { createAdminClient } = await import("@/lib/auth/admin");
    const admin = createAdminClient();
    const userRes = await admin.auth.admin.getUserById(coachId).catch(() => null);
    email = userRes?.data?.user?.email ?? null;
  }
  if (!email) return;

  const daysApproved = Math.floor((Date.now() - new Date(row.approved_at).getTime()) / 86_400_000);
  const { sendCoachActivationReminderEmail } = await import("@/lib/email");
  await sendCoachActivationReminderEmail({
    email,
    coachName:    row.full_name ?? row.display_name,
    daysApproved,
  });

  // 1-year TTL — effectively a "once ever" marker.
  await env.KV_CACHE.put(dedupKey, new Date().toISOString(), {
    expirationTtl: 365 * 86_400,
  });
}

// ── helpers ────────────────────────────────────────────────────────────────

async function hashId(seed: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
  return Array.from(new Uint8Array(buf))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
