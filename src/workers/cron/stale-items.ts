/**
 * Weekly stale-item detector — runs Mondays at 03:00 UTC.
 *
 * Scans for users who haven't been active recently AND own active Plaid
 * Items. Each Item costs ~$0.50/month regardless of whether the user is
 * engaged — letting them sit indefinitely is the single largest avoidable
 * Plaid expense.
 *
 * Decision rules (no AI yet — that's a follow-up):
 *   • Re-engage (active ≤ 30d):    enqueue a reengage email
 *   • Warn (30d < active ≤ 60d):   enqueue a 7-day-warning email
 *   • Surface (active > 60d):      record in plaid_orphaned_items for
 *                                  admin review at /admin/orphaned-items.
 *                                  We do NOT auto-revoke — admin confirms.
 */

import type {
  D1Database,
  Queue,
} from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.stale-items" });

interface StaleItemEnv {
  DB_CORE: D1Database;
  DB_AUDIT: D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

interface Candidate {
  user_id: string;
  last_active_at: string | null;
  plaid_item_id: string;
  subscription_status: string | null;
}

const REENGAGE_AFTER_DAYS = 21;
const WARN_AFTER_DAYS = 30;
const SURFACE_AFTER_DAYS = 60;
/** Don't send the same user another re-engage email within this window. */
const REENGAGE_DEDUP_DAYS = 14;

/** Page size for the candidate scan. Keyset-paginated on the unique Plaid
 *  item_id so EVERY stale item is processed each run. A fixed `LIMIT 500` with
 *  no cursor processed the same first 500 every week — at scale the bulk of
 *  inactive items (the avoidable Plaid spend this cron exists to catch) were
 *  never surfaced. Audit writes stay sequential (the hash chain is
 *  order-dependent), so this paginates inline rather than fanning out. */
const PAGE = 500;

export async function runStaleItemDetector(env: StaleItemEnv): Promise<void> {
  const reengageCutoff = isoDaysAgo(REENGAGE_AFTER_DAYS);

  // Find candidates: any user with an active Plaid Item whose last_active_at
  // is older than the re-engage threshold (or null = never seen). Keyset on
  // pi.item_id (unique per row — a user with N items yields N rows, so a
  // user_id cursor could skip the 2nd+ item at a page boundary).
  let cursor = "";
  let page = 0;
  const totals = { reengage: 0, warn: 0, surface: 0 };

  for (;;) {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT p.id AS user_id, p.last_active_at, pi.item_id AS plaid_item_id,
                s.status AS subscription_status
         FROM profiles p
         JOIN plaid_items pi ON pi.user_id = p.id AND pi.status = 'active'
         LEFT JOIN subscriptions s ON s.user_id = p.id
         WHERE (p.last_active_at IS NULL OR p.last_active_at < ?)
           AND pi.item_id > ?
           AND NOT EXISTS (
             SELECT 1 FROM plaid_orphaned_items poi
             WHERE poi.plaid_item_id = pi.item_id AND poi.resolved_at IS NULL
           )
         ORDER BY pi.item_id
         LIMIT ?`,
      )
      .bind(reengageCutoff, cursor, PAGE)
      .all<Candidate>();

    if (!results || results.length === 0) break;

    const pageCounts = { reengage: 0, warn: 0, surface: 0 };
    for (const row of results) {
      const days = daysSince(row.last_active_at);
      const decision = classify(days);
      try {
        await executeDecision(env, row, decision);
        await writeAudit(env, row.user_id, { decision, days, itemId: row.plaid_item_id });
        pageCounts[decision]++;
      } catch (err) {
        // Isolate one bad user: executeDecision can throw on EMAIL_QUEUE.send or
        // its D1 writes (notification_log / plaid_orphaned_items). Without this
        // guard a single transient/poison failure propagates out of the keyset
        // loop and aborts the whole sweep, stranding every later stale item —
        // and because the scan re-runs from cursor="" each week ordered by
        // item_id, a reliably-failing early row would block the same point every
        // run, so the avoidable Plaid cost this cron exists to catch accrues
        // indefinitely. Mirrors the per-user try/catch in trial-emails /
        // winback sendStage.
        log.error("stale_item_user_failed", {
          userId: row.user_id,
          itemId: row.plaid_item_id,
          decision,
          err,
        });
      }
    }

    totals.reengage += pageCounts.reengage;
    totals.warn     += pageCounts.warn;
    totals.surface  += pageCounts.surface;
    log.info("stale_items_page_processed", { page, items: results.length, ...pageCounts });
    page++;

    if (results.length < PAGE) break;
    cursor = results[results.length - 1]!.plaid_item_id;
  }

  log.info("stale_items_run_complete", { pages: page, ...totals });
}

type Decision = "reengage" | "warn" | "surface";

function classify(daysSinceActive: number | null): Decision {
  // null = never seen → treat as "surface" so admin reviews before we churn.
  if (daysSinceActive === null) return "surface";
  if (daysSinceActive > SURFACE_AFTER_DAYS) return "surface";
  if (daysSinceActive > WARN_AFTER_DAYS) return "warn";
  return "reengage";
}

async function executeDecision(
  env: StaleItemEnv,
  candidate: Candidate,
  decision: Decision,
): Promise<void> {
  // Email needs the user's address — fetch from Supabase auth in the route
  // handler that triggers this OR pull from profiles if we mirror it.
  // For now we enqueue with userId only; the email consumer resolves the
  // address itself (it can read from profiles + Supabase auth admin).
  switch (decision) {
    case "reengage": {
      // Dedup: skip if we already sent a reengage email to this user in
      // the last REENGAGE_DEDUP_DAYS. Without this, a user inactive 22-29
      // days gets re-emailed every Monday until they roll into the warn
      // bucket.
      if (await alreadyReengagedRecently(env.DB_CORE, candidate.user_id)) {
        return;
      }
      await env.EMAIL_QUEUE.send({
        type: "reengage",
        userId: candidate.user_id,
      });
      // Log the send so the next cron run sees it. The `reengage:stale:`
      // prefix distinguishes these from trial reengage rows that use the
      // same notification_type='reengagement' bucket.
      await env.DB_CORE
        .prepare(
          `INSERT INTO notification_log
             (id, user_id, notification_type, sent_at, email_subject)
           VALUES (?, ?, 'reengagement', ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          candidate.user_id,
          new Date().toISOString(),
          `reengage:stale:${candidate.user_id}`,
        )
        .run();
      return;
    }
    case "warn":
      await env.EMAIL_QUEUE.send({
        type: "bank_disconnect_warning",
        userId: candidate.user_id,
        daysUntilDisconnect: 7,
      });
      return;
    case "surface":
      // Record an orphan row for admin review. Auto-revoke is intentionally
      // not done here — admin confirms at /admin/orphaned-items.
      await env.DB_CORE
        .prepare(
          `INSERT INTO plaid_orphaned_items
             (id, plaid_item_id, user_id, subscription_status)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(plaid_item_id, detected_at) DO NOTHING`,
        )
        .bind(
          crypto.randomUUID(),
          candidate.plaid_item_id,
          candidate.user_id,
          candidate.subscription_status,
        )
        .run();
      return;
  }
}

async function writeAudit(
  env: StaleItemEnv,
  userId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    // Route through the Next-free hash-chain writer so this row joins the
    // tamper-evident chain instead of being left NULL-hashed (and skipped by
    // verifyAuditChain). Mirrors the daily-cron + queue-consumer writers.
    const { insertAuditRowWithEnv } = await import("@/lib/audit-core");
    await insertAuditRowWithEnv(env.DB_AUDIT, {
      userId,
      action: "stale_item.decision",
      metadata,
    });
  } catch {
    /* never block on audit */
  }
}

async function alreadyReengagedRecently(db: D1Database, userId: string): Promise<boolean> {
  const cutoff = isoDaysAgo(REENGAGE_DEDUP_DAYS);
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ?
         AND notification_type = 'reengagement'
         AND email_subject LIKE 'reengage:stale:%'
         AND sent_at > ?
       LIMIT 1`,
    )
    .bind(userId, cutoff)
    .first<{ hit: number }>();
  return !!row;
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}
