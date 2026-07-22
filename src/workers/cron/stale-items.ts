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
 *
 * Per-run bound + resumable cursor (2026-07-10 perf audit): each candidate
 * costs several subrequests (a dedup read, an EMAIL_QUEUE.send, a hash-
 * chained audit write — 2 subrequests via insertAuditRowWithEnv — and, for
 * "reengage"/"surface" decisions, a D1 write). The OLD inline loop kept
 * paging (PAGE=500) within the SAME cron invocation until a short page,
 * uncapped: once ≥~300-500 stale items existed in one run, a single
 * invocation could exceed the consumer worker's ~1,000-subrequest ceiling —
 * and because the scan always restarted from cursor="" ordered by item_id,
 * the SAME low-item_id rows failed at the same point every week, so the
 * backlog past that point was never reached. The candidate scan is now
 * capped at MAX_CANDIDATES_PER_RUN per run, with the keyset cursor persisted
 * in KV across runs (resume where the run left off; reset to "" once a full
 * lap of the eligible set completes) so every stale item eventually gets
 * processed instead of the same head of the list retrying forever. The
 * non-audit D1 writes for a run's candidates (notification_log /
 * plaid_orphaned_items inserts) are collected and issued via ONE
 * `DB_CORE.batch()` call instead of one `.run()` per candidate; the
 * hash-chained audit writes stay strictly sequential (chain order matters).
 */

import type {
  D1Database,
  D1PreparedStatement,
  KVNamespace,
  Queue,
} from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.stale-items" });

interface StaleItemEnv {
  DB_CORE: D1Database;
  DB_AUDIT: D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  /** Cross-run cursor persistence (see the file header). Optional/best-effort
   *  — an unbound KV just means every run restarts from the beginning of the
   *  keyset (the pre-fix behavior), still correct, just without the
   *  resume/rotation improvement. */
  KV_CACHE?: KVNamespace;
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

/** Page size for the underlying SELECT (D1 round-trip size, unrelated to the
 *  per-run processing cap below). */
const PAGE = 500;

/** Hard per-run cap on candidates PROCESSED (not just fetched) — bounds this
 *  cron's worst-case subrequest count to roughly
 *  MAX_CANDIDATES_PER_RUN × (1 dedup-read + 1 email-send + 1 audit-write×2 +
 *  up to 1 batched D1 write) ≈ 200 × 5 = 1,000, safely under the consumer
 *  worker's per-invocation ceiling even without accounting for the D1-write
 *  batching below. A backlog beyond this drains over subsequent weekly runs
 *  via the persisted cursor. */
const MAX_CANDIDATES_PER_RUN = 200;

/** KV key for the cross-run keyset cursor (plaid_item_id of the last
 *  candidate processed). */
const CURSOR_KV_KEY = "cron:stale_items:cursor";

async function loadCursor(kv: KVNamespace | undefined): Promise<string> {
  if (!kv) return "";
  try {
    return (await kv.get(CURSOR_KV_KEY)) ?? "";
  } catch (err) {
    log.warn("cursor_read_failed", { err });
    return "";
  }
}

async function saveCursor(kv: KVNamespace | undefined, cursor: string): Promise<void> {
  if (!kv) return;
  // No TTL — the cursor must persist indefinitely across weekly runs (an
  // expired cursor would silently reset to "", re-scanning from the head
  // instead of resuming, exactly the bug being fixed here).
  await kv.put(CURSOR_KV_KEY, cursor).catch((err) => log.warn("cursor_write_failed", { err }));
}

export async function runStaleItemDetector(env: StaleItemEnv): Promise<void> {
  const reengageCutoff = isoDaysAgo(REENGAGE_AFTER_DAYS);

  // Find candidates: any user with an active Plaid Item whose last_active_at
  // is older than the re-engage threshold (or null = never seen). Keyset on
  // pi.item_id (unique per row — a user with N items yields N rows, so a
  // user_id cursor could skip the 2nd+ item at a page boundary).
  let cursor = await loadCursor(env.KV_CACHE);
  const startCursor = cursor;
  let page = 0;
  let processed = 0;
  let reachedEnd = false;
  const totals = { reengage: 0, warn: 0, surface: 0 };

  for (;;) {
    const remaining = MAX_CANDIDATES_PER_RUN - processed;
    if (remaining <= 0) break;
    const limit = Math.min(PAGE, remaining);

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
      .bind(reengageCutoff, cursor, limit)
      .all<Candidate>();

    if (!results || results.length === 0) { reachedEnd = true; break; }

    const pageCounts = { reengage: 0, warn: 0, surface: 0 };
    // Non-audit D1 writes (notification_log / plaid_orphaned_items inserts)
    // for this page, batched into ONE DB_CORE.batch() call below instead of
    // one .run() per candidate. The hash-chained audit write stays a
    // separate, strictly-sequential await per candidate (order-dependent).
    const batchedWrites: D1PreparedStatement[] = [];
    for (const row of results) {
      const days = daysSince(row.last_active_at);
      const decision = classify(days);
      try {
        const write = await buildDecisionWrite(env, row, decision);
        if (write) batchedWrites.push(write);
        await writeAudit(env, row.user_id, { decision, days, itemId: row.plaid_item_id });
        pageCounts[decision]++;
      } catch (err) {
        // Isolate one bad user: buildDecisionWrite can throw on EMAIL_QUEUE.send
        // or its own D1 read. Without this guard a single transient/poison
        // failure propagates out of the keyset loop and aborts the whole
        // sweep, stranding every later stale item in this run. Mirrors the
        // per-user try/catch in trial-emails / winback sendStage.
        log.error("stale_item_user_failed", {
          userId: row.user_id,
          itemId: row.plaid_item_id,
          decision,
          err,
        });
      }
    }
    if (batchedWrites.length > 0) {
      await env.DB_CORE.batch(batchedWrites);
    }

    totals.reengage += pageCounts.reengage;
    totals.warn     += pageCounts.warn;
    totals.surface  += pageCounts.surface;
    processed += results.length;
    log.info("stale_items_page_processed", { page, items: results.length, ...pageCounts });
    page++;

    cursor = results[results.length - 1]!.plaid_item_id;
    if (results.length < limit) { reachedEnd = true; break; }
  }

  // Persist the cursor for next run: reached the end of the eligible set →
  // wrap to "" so the next run starts a fresh lap (and eventually re-covers
  // users who roll back into the stale window); otherwise resume exactly
  // where this run stopped so the backlog drains forward instead of the same
  // head of the keyset retrying every week.
  await saveCursor(env.KV_CACHE, reachedEnd ? "" : cursor);

  log.info("stale_items_run_complete", {
    pages: page,
    processed,
    startCursor,
    endCursor: reachedEnd ? "" : cursor,
    wrapped: reachedEnd,
    ...totals,
  });
}

type Decision = "reengage" | "warn" | "surface";

function classify(daysSinceActive: number | null): Decision {
  // null = never seen → treat as "surface" so admin reviews before we churn.
  if (daysSinceActive === null) return "surface";
  if (daysSinceActive > SURFACE_AFTER_DAYS) return "surface";
  if (daysSinceActive > WARN_AFTER_DAYS) return "warn";
  return "reengage";
}

/**
 * Runs the decision's side effects (dedup read + EMAIL_QUEUE.send) and
 * returns the D1 write (if any) to batch — never `.run()`s it directly, so
 * the caller can collect one page's writes into a single DB_CORE.batch()
 * call. Same SQL/binds/EMAIL_QUEUE payloads as before this fix; only HOW the
 * write is issued changed.
 */
async function buildDecisionWrite(
  env: StaleItemEnv,
  candidate: Candidate,
  decision: Decision,
): Promise<D1PreparedStatement | null> {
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
        return null;
      }
      await env.EMAIL_QUEUE.send({
        type: "reengage",
        userId: candidate.user_id,
      });
      // Log the send so the next cron run sees it. The `reengage:stale:`
      // prefix distinguishes these from trial reengage rows that use the
      // same notification_type='reengagement' bucket.
      return env.DB_CORE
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
        );
    }
    case "warn":
      await env.EMAIL_QUEUE.send({
        type: "bank_disconnect_warning",
        userId: candidate.user_id,
        daysUntilDisconnect: 7,
        reason: "inactive",
      });
      return null;
    case "surface":
      // Record an orphan row for admin review. Auto-revoke is intentionally
      // not done here — admin confirms at /admin/orphaned-items.
      return env.DB_CORE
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
        );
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
    // Sequential, never batched/parallelized — the hash chain is
    // order-dependent (each row's prev_hash must reflect the row written
    // immediately before it).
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
