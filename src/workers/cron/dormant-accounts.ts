/**
 * Dormant-account pruning sweep — weekly (09:00 UTC Monday dispatcher).
 *
 * Targets a distinct, cheap, high-confidence dormancy signal: Plaid Items
 * stuck in `needs_reauth` for a long time (`requires_reauth_at` older than
 * DORMANT_REAUTH_DAYS) whose owner is an ACTIVE subscriber. These bill Plaid
 * per connected account every month but yield NO fresh data — the connection
 * is broken and the user has repeatedly ignored the in-app reconnect prompt.
 * That's the clearest "paying for nothing" case for an engaged user.
 *
 * Why this signal (not transaction dormancy):
 *   • `needs_reauth` + `requires_reauth_at` both live in compound-core, so
 *     detection is a single indexed read — no per-item cross-shard ledger
 *     query for "last transaction date".
 *   • A quiet but HEALTHY account (e.g. a savings account with no activity)
 *     stays `status='active'` and is never touched — we only prune connections
 *     that are actually broken, so we never drop a working balance feed.
 *   • It's orthogonal to the neighbours: the entitlement reaper handles
 *     CHURNED users (cancelled/past_due/paused), stale-items.ts handles
 *     INACTIVE users, the orphan/zombie detectors handle cancelled-user and
 *     zero-account husks. None of them catch a long-broken connection owned by
 *     an active, engaged subscriber.
 *
 * Safety posture (deliberately conservative — mirrors stale-items.ts):
 *   • DETECT-ONLY by default. Without PLAID_DORMANT_PRUNE_ENABLED='true' the
 *     sweep only counts candidates + records them to `plaid_orphaned_items`
 *     (status 'dormant_reauth') for admin review at /admin/orphaned-items. No
 *     email, no disconnect.
 *   • ACTION mode (flag on) ADDS a one-time user warning email per item
 *     (KV-deduped, grace period) so the user can reconnect before anything
 *     happens — it does NOT auto-revoke. The actual disconnect stays
 *     admin-confirmed through the existing /admin/orphaned-items revoke (which
 *     correctly runs on the MAIN worker — `revokeAllUserPlaidItems` needs
 *     getEnvAsync, unavailable in this consumer cron context). This matches the
 *     established "we do NOT auto-revoke — admin confirms" rule in
 *     stale-items.ts; an automated revoke step can be layered on later via the
 *     MAIN_APP service binding once candidate volume is understood.
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "cron.dormant-accounts" });

export interface DormantAccountsEnv {
  DB_CORE:                    D1Database;
  KV_CACHE:                   KVNamespace;
  EMAIL_QUEUE:                Queue<unknown>;
  /** "true" → ACTION mode (warn the user). Anything else = DETECT-ONLY. */
  PLAID_DORMANT_PRUNE_ENABLED?: string;
  ANALYTICS?:                 import("@cloudflare/workers-types").AnalyticsEngineDataset;
}

/** A connection stuck in needs_reauth at least this long is "dormant". */
const DORMANT_REAUTH_DAYS = 90;
/** Days of grace the warning email gives the user to reconnect. */
const DORMANT_WARN_GRACE_DAYS = 14;
/** Per-run candidate cap — bounded work, drains over multiple weeks. */
const DORMANT_BATCH = 200;

interface DormantCandidate {
  plaid_item_id:   string; // external Plaid item_id (matches the other detectors)
  internal_id:     string; // plaid_items.id
  user_id:         string;
  requires_reauth_at: string | null;
}

export interface DormantSweepResult {
  detected:  number;
  surfaced:  number;
  warned:    number;
  actionMode: boolean;
}

export async function runDormantAccountSweep(env: DormantAccountsEnv): Promise<DormantSweepResult> {
  const actionMode = env.PLAID_DORMANT_PRUNE_ENABLED === "true";
  const cutoff = new Date(Date.now() - DORMANT_REAUTH_DAYS * 86_400_000).toISOString();

  let candidates: DormantCandidate[] = [];
  try {
    // Broken connection (needs_reauth past the dormancy window) owned by an
    // ACTIVE/trialing subscriber — exclude churned users (the reaper's domain).
    // demo-% items are seed fixtures, never real Plaid connections.
    const res = await env.DB_CORE
      .prepare(
        `SELECT DISTINCT pi.item_id AS plaid_item_id, pi.id AS internal_id,
                pi.user_id AS user_id, pi.requires_reauth_at AS requires_reauth_at
         FROM plaid_items pi
         JOIN subscriptions s ON s.user_id = pi.user_id
         WHERE pi.status = 'needs_reauth'
           AND pi.item_id NOT LIKE 'demo-%'
           AND pi.requires_reauth_at IS NOT NULL
           AND pi.requires_reauth_at < ?
           AND s.status IN ('active','trialing')
         ORDER BY pi.requires_reauth_at ASC
         LIMIT ?`,
      )
      .bind(cutoff, DORMANT_BATCH)
      .all<DormantCandidate>();
    candidates = res.results ?? [];
  } catch (err) {
    log.error("dormant_query_failed", { err });
    return { detected: 0, surfaced: 0, warned: 0, actionMode };
  }

  const result: DormantSweepResult = { detected: candidates.length, surfaced: 0, warned: 0, actionMode };
  writeMetric(env, "cost.dormant_accounts", { value: candidates.length, label1: actionMode ? "action" : "detect" });
  if (candidates.length === 0) return result;

  for (const c of candidates) {
    // Always surface to the admin orphaned-items queue (idempotent on the daily
    // detected_at). status 'dormant_reauth' distinguishes these from the
    // cancelled-user orphans + zero-account zombies in the same table.
    try {
      await env.DB_CORE
        .prepare(
          `INSERT OR IGNORE INTO plaid_orphaned_items
             (id, plaid_item_id, user_id, subscription_status)
           VALUES (?, ?, ?, 'dormant_reauth')`,
        )
        .bind(`${c.plaid_item_id}-${new Date().toISOString().slice(0, 10)}`, c.plaid_item_id, c.user_id)
        .run();
      result.surfaced++;
    } catch (err) {
      log.warn("dormant_surface_failed", { plaidItemId: c.plaid_item_id, err });
    }

    if (!actionMode) continue;

    // ACTION mode — warn the user ONCE so they can reconnect before admin acts.
    // KV-deduped per item so we don't re-warn every Monday during the grace.
    const warnKey = `dormant-warn:${c.internal_id}`;
    try {
      const already = await env.KV_CACHE.get(warnKey);
      if (already) continue;
      await env.EMAIL_QUEUE.send({
        // Reuses the existing reconnect-prompt email (the consumer resolves the
        // recipient from userId). Semantics line up: "reconnect this bank or it
        // will be disconnected".
        type: "bank_disconnect_warning",
        userId: c.user_id,
        daysUntilDisconnect: DORMANT_WARN_GRACE_DAYS,
        reason: "dormant_reauth",
      });
      // TTL outlasts the grace so a slow week doesn't re-warn early.
      await env.KV_CACHE.put(warnKey, new Date().toISOString(), {
        expirationTtl: (DORMANT_WARN_GRACE_DAYS + 14) * 86_400,
      });
      result.warned++;
    } catch (err) {
      log.warn("dormant_warn_failed", { plaidItemId: c.plaid_item_id, err });
    }
  }

  log.info("dormant_sweep_complete", { ...result });
  return result;
}
