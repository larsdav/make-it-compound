/**
 * Entitlement reaper — stop paying Plaid for users who can no longer reach the
 * app.
 *
 * The fast path already revokes inline: a subscription-deleted event →
 * revokeAllUserPlaidItems (app/api/webhooks/paddle). This daily sweep is the
 * BACKSTOP for the states that path misses:
 *   • past_due / unpaid / paused that sit in dunning and may NEVER reach
 *     `deleted` (the largest avoidable leak),
 *   • bootstrapped trials that expired without ever hitting a webhook,
 *   • cancellations whose inline revoke failed or whose webhook was missed.
 *
 * For each candidate it re-checks entitlement with the SAME logic as the
 * middleware gate (isEntitledToApp — covers coach/household/sponsored-seat
 * coverage plus the founder-admin override, so the ADMIN_EMAIL account's
 * cancelled personal sub never reaps their banks — the 2026-07-06 incident)
 * so a user still covered by another source is never revoked. Timing
 * comes from `entitlement_lost_at` (migration 0103, set-once on the webhook
 * transition) with a trial_ends_at fallback. Grace is per-status: terminal
 * states reap fast, recoverable dunning waits out the provider's retry cycle.
 *
 * Runs in the MAIN worker (via /api/jobs/reap-entitlements) because
 * revokeAllUserPlaidItems needs the Next.js env (Plaid client + encryption key
 * via getEnvAsync) that the consumer's scheduled handler doesn't have.
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import { isEntitledToApp, entitlementLostAt, type OwnSubRow } from "@/lib/billing/entitlement";
import { logger } from "@/lib/log";

const log = logger.child({ module: "billing.entitlement-reaper" });

/** Days past entitlement loss before revoking, keyed by current sub status. */
const GRACE_DAYS: Record<string, number> = {
  cancelled: 3,  // terminal; the inline deleted-handler usually already revoked
  trialing:  5,  // terminal trial expiry; lapse is exact (trial_ends_at)
  past_due:  21, // recoverable — must outlast the provider's dunning retries (~3 weeks)
  paused:    21, // recoverable
};
const DEFAULT_GRACE_DAYS = 21;
/** Warn the user this many days before the revoke fires. */
const WARN_LEAD_DAYS = 4;
/** KV dedup window for the warning email (one warn per user per cycle). */
const WARN_DEDUP_TTL_S = 10 * 24 * 60 * 60;

const PAGE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ReaperEnv {
  DB_CORE:     D1Database;
  KV_CACHE:    KVNamespace;
  EMAIL_QUEUE: Queue<unknown>;
}

interface CandidateRow extends OwnSubRow {
  user_id: string;
}

export interface ReaperResult {
  scanned:  number;
  skipped:  number; // still entitled via another source, or undateable
  warned:   number;
  revoked:  number;
  failed:   number;
}

export async function runEntitlementReaper(env: ReaperEnv): Promise<ReaperResult> {
  const now = new Date();
  const nowIso = now.toISOString();
  const result: ReaperResult = { scanned: 0, skipped: 0, warned: 0, revoked: 0, failed: 0 };

  // Lazy import: revokeAllUserPlaidItems pulls getEnvAsync + the Plaid SDK.
  const { revokeAllUserPlaidItems } = await import("@/lib/plaid/revoke");

  let cursor = "";
  for (;;) {
    // Cheap pre-filter: users with a still-billing Plaid item whose OWN sub is
    // non-granting (carries a loss stamp) or is a trial past its end. This is a
    // SUPERSET — cancelled-but-still-in-paid-period rows carry a stamp yet
    // still grant access; the per-row isEntitledToApp re-check below decides.
    // Keyset on user_id so every candidate is processed across pages.
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT s.user_id, s.status, s.trial_ends_at, s.current_period_ends_at, s.entitlement_lost_at
         FROM subscriptions s
         WHERE s.user_id > ?
           AND EXISTS (
             SELECT 1 FROM plaid_items pi
             WHERE pi.user_id = s.user_id AND pi.status != 'disconnected'
           )
           AND (
             s.entitlement_lost_at IS NOT NULL
             OR (s.status = 'trialing' AND s.trial_ends_at IS NOT NULL AND s.trial_ends_at < ?)
           )
         ORDER BY s.user_id
         LIMIT ?`,
      )
      .bind(cursor, nowIso, PAGE)
      .all<CandidateRow>();

    if (!results || results.length === 0) break;

    for (const row of results) {
      result.scanned++;

      // Authoritative re-check: still covered by coach/household/seat? Skip.
      if (await isEntitledToApp(env, row.user_id, row, now)) {
        result.skipped++;
        continue;
      }

      const lostAt = entitlementLostAt(row, now);
      if (!lostAt) {
        // Can't date the loss — never guess a revocation time.
        result.skipped++;
        continue;
      }

      const ageDays = Math.floor((now.getTime() - new Date(lostAt).getTime()) / DAY_MS);
      const grace = GRACE_DAYS[row.status] ?? DEFAULT_GRACE_DAYS;

      if (ageDays >= grace) {
        try {
          const r = await revokeAllUserPlaidItems(row.user_id, "entitlement_lapsed_reaper");
          result.revoked++;
          log.info("reaped", { userId: row.user_id, status: row.status, ageDays, ...r });
        } catch (err) {
          result.failed++;
          log.error("reap_revoke_failed", { userId: row.user_id, err });
        }
      } else if (ageDays >= grace - WARN_LEAD_DAYS) {
        if (await warnOnce(env, row.user_id)) {
          await env.EMAIL_QUEUE
            .send({
              type: "bank_disconnect_warning",
              userId: row.user_id,
              daysUntilDisconnect: Math.max(1, grace - ageDays),
              // Selects the lapsed-subscription copy branch ("resubscribe to
              // keep your banks") — the default "reconnect" copy is wrong
              // advice for a churned user whose banks sync fine.
              reason: "entitlement_lapsed",
            })
            .then(() => { result.warned++; })
            .catch((err: unknown) => log.error("reap_warn_enqueue_failed", { userId: row.user_id, err }));
        }
      }
    }

    if (results.length < PAGE) break;
    cursor = results[results.length - 1]!.user_id;
  }

  // Persist the run result so the consumer's cost-alert cron can detect a
  // reaper that stopped running (stale record) or one that's failing to revoke
  // (failed > 0) — see checkReaperHealth in src/workers/cron/cost-alerts.ts.
  // Both workers share the KV_CACHE namespace. No TTL: a dead reaper must leave
  // a STALE record behind (a disappearing record would read as "never ran" and
  // silently suppress the alert). KV blip is non-fatal — the staleness check
  // tolerates a missed write.
  try {
    await env.KV_CACHE.put(
      "metrics:reaperHealth",
      JSON.stringify({ ...result, at: nowIso }),
    );
  } catch (err) {
    log.warn("reaper_health_kv_write_failed", { err });
  }

  log.info("entitlement_reaper_complete", { ...result });
  return result;
}

/** True if we should warn this user now (and records the warn). KV-deduped so
 *  a user in the warn window isn't re-emailed every daily run. */
async function warnOnce(env: ReaperEnv, userId: string): Promise<boolean> {
  const key = `reap-warn:${userId}`;
  try {
    if (await env.KV_CACHE.get(key)) return false;
    await env.KV_CACHE.put(key, "1", { expirationTtl: WARN_DEDUP_TTL_S });
  } catch {
    // KV blip — fall through and warn (a duplicate warn is harmless).
  }
  return true;
}
