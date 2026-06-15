/**
 * Subscription cancellation & reactivation lifecycle (Gap 5).
 *
 * Called from the Stripe webhook (the only writer of subscription state):
 *
 *   • applyCancellationLifecycle — on `customer.subscription.deleted`
 *     (consumer branch), AFTER the existing Plaid revocation. Stamps
 *     budget_setup.cancelled_at on the active setup, snapshots the method
 *     onto profiles.last_active_method (so /app/reactivate can render "your
 *     X setup is saved" without scanning setup rows), soft-pauses the active
 *     coach connection (inactive_at — the connection is NOT removed), and
 *     notifies the coach + household members. NO method data is deleted:
 *     fixed_bills, sinking_funds, zero_based/50-30-20 categories, custom
 *     snapshots, and every mapping table stay intact.
 *
 *   • applyReactivationLifecycle — when a consumer subscription transitions
 *     back to active/trialing from a locally `cancelled` row. Inside
 *     RESTORE_WINDOW_DAYS it clears cancelled_at (pure un-cancel — no data
 *     migration, no re-onboarding); past the window the stale setup is
 *     archived with archived_reason 'expired' and the user starts fresh at
 *     the method picker. Also clears coach_connections.inactive_at, restores
 *     household-member messaging, and bumps the profiles reactivation
 *     counters that drive the dashboard welcome-back banner.
 *
 * Both functions are idempotent (every UPDATE is guarded by the stamp it
 * sets) so a Stripe webhook replay is a no-op apart from best-effort email
 * enqueues, which run last and never throw.
 *
 * The re-engagement email sequence (day 1/7/30) is NOT enqueued here — the
 * daily winback cron (src/workers/cron/winback.ts) scans for cancelled
 * subscriptions by exact day offset, which gives suppression-on-resubscribe
 * for free (a reactivation flips subscriptions.status off `cancelled` and
 * the user drops out of the candidate scan).
 *
 * Behavioral contract: specs/subscriptions-and-billing.md +
 * specs/budget-methods.md §Cancellation.
 */

import type { D1Database, Queue, KVNamespace } from "@cloudflare/workers-types";
import { writeAuditLog } from "@/lib/audit";
import { invalidateProfileCache } from "@/lib/subscription";
import { logger } from "@/lib/log";

const log = logger.child({ module: "billing.cancellation-lifecycle" });

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Cancelled setups are restorable for 12 months, then expire to a fresh start. */
export const RESTORE_WINDOW_DAYS = 365;

interface LifecycleEnv {
  DB_CORE:     D1Database;
  KV_CACHE:    KVNamespace;
  EMAIL_QUEUE: Queue<unknown>;
}

interface HouseholdMemberLite {
  id: string;
}

/** Non-owner members of the household this user OWNS (empty when not an owner). */
async function ownedHouseholdMembers(env: LifecycleEnv, userId: string): Promise<HouseholdMemberLite[]> {
  const owned = await env.DB_CORE
    .prepare("SELECT id FROM households WHERE owner_id = ? LIMIT 1")
    .bind(userId)
    .first<{ id: string }>();
  if (!owned?.id) return [];
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ? AND id != ? LIMIT 20")
    .bind(owned.id, userId)
    .all<{ id: string }>();
  return results ?? [];
}

async function firstNameOf(env: LifecycleEnv, userId: string): Promise<string> {
  const row = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ full_name: string | null }>();
  return (row?.full_name?.split(" ")[0] ?? "").trim() || "Your partner";
}

/**
 * Consumer subscription actually ended (period end reached). Idempotent.
 * Never throws — a lifecycle failure must not fail the webhook envelope
 * (the canonical subscription-state write already committed).
 */
export async function applyCancellationLifecycle(env: LifecycleEnv, userId: string): Promise<void> {
  try {
    // Method snapshot: prefer the current (non-archived) setup, fall back to
    // the most recent row so a user who cancelled mid-method-change still
    // gets a sensible "your X setup is saved" on /app/reactivate.
    const methodRow = await env.DB_CORE
      .prepare(
        `SELECT budget_method FROM budget_setup
         WHERE user_id = ?
         ORDER BY (archived_at IS NULL) DESC, created_at DESC LIMIT 1`,
      )
      .bind(userId)
      .first<{ budget_method: string }>();
    const method = methodRow?.budget_method ?? null;

    await env.DB_CORE.batch([
      env.DB_CORE
        .prepare(
          `UPDATE budget_setup
           SET cancelled_at = ${NOW_SQL}, updated_at = ${NOW_SQL}
           WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL`,
        )
        .bind(userId),
      env.DB_CORE
        .prepare(
          `UPDATE profiles SET last_active_method = ?, updated_at = ${NOW_SQL}
           WHERE id = ?`,
        )
        .bind(method, userId),
      // Soft-pause the coaching connection — the relationship survives the
      // cancellation and is restored on reactivation by clearing the stamp.
      env.DB_CORE
        .prepare(
          `UPDATE coach_connections
           SET inactive_at = ${NOW_SQL}, updated_at = ${NOW_SQL}
           WHERE customer_id = ? AND status = 'active' AND inactive_at IS NULL`,
        )
        .bind(userId),
    ]);

    void writeAuditLog(null, {
      userId,
      action:       "subscription.cancelled",
      resourceType: "subscription",
      resourceId:   userId,
      success:      true,
      metadata:     { method, lifecycle: "setup_preserved" },
    });

    // ── Best-effort notifications (after canonical state) ──────────────────
    const clientFirstName = await firstNameOf(env, userId);

    const coachConn = await env.DB_CORE
      .prepare(
        `SELECT coach_id FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(userId)
      .first<{ coach_id: string }>();
    if (coachConn?.coach_id) {
      await env.EMAIL_QUEUE
        .send({ type: "client_cancelled", userId: coachConn.coach_id, clientName: clientFirstName })
        .catch((err: unknown) => log.error("client_cancelled_enqueue_failed", { userId, err }));
    }

    // Household members lose access automatically via gateForApp (owner
    // bundling) — this is the explanation email only.
    for (const member of await ownedHouseholdMembers(env, userId)) {
      await env.EMAIL_QUEUE
        .send({ type: "household_owner_cancelled", userId: member.id, ownerName: clientFirstName })
        .catch((err: unknown) => log.error("household_cancelled_enqueue_failed", { userId, memberId: member.id, err }));
    }
  } catch (err) {
    log.error("cancellation_lifecycle_failed", { userId, err });
  }
}

export interface ReactivationResult {
  /** True when the saved setup aged past the restore window and was archived. */
  expired: boolean;
  /** The method restored (or null when nothing was saved / it expired). */
  method: string | null;
  needsPlaidReconnect: boolean;
}

/**
 * Consumer subscription came back (active/trialing) for a user whose local
 * row was `cancelled`. Idempotent per cancelled setup; never throws.
 */
export async function applyReactivationLifecycle(env: LifecycleEnv, userId: string): Promise<ReactivationResult> {
  const result: ReactivationResult = { expired: false, method: null, needsPlaidReconnect: false };
  try {
    const cancelled = await env.DB_CORE
      .prepare(
        `SELECT id, budget_method, cancelled_at FROM budget_setup
         WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NOT NULL LIMIT 1`,
      )
      .bind(userId)
      .first<{ id: string; budget_method: string; cancelled_at: string }>();

    if (cancelled) {
      const ageMs   = Date.now() - new Date(cancelled.cancelled_at).getTime();
      const expired = ageMs > RESTORE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
      result.expired = expired;
      result.method  = expired ? null : cancelled.budget_method;

      if (expired) {
        // Past the restore window: archive (never delete) and clear the
        // snapshot so no surface claims a restore happened. The freed
        // active-setup slot routes the user to the method picker fresh.
        await env.DB_CORE.batch([
          env.DB_CORE
            .prepare(
              `UPDATE budget_setup
               SET archived_at = ${NOW_SQL}, archived_reason = 'expired', updated_at = ${NOW_SQL}
               WHERE id = ? AND user_id = ?`,
            )
            .bind(cancelled.id, userId),
          env.DB_CORE
            .prepare(`UPDATE profiles SET last_active_method = NULL, updated_at = ${NOW_SQL} WHERE id = ?`)
            .bind(userId),
        ]);
      } else {
        await env.DB_CORE
          .prepare(
            `UPDATE budget_setup
             SET cancelled_at = NULL, updated_at = ${NOW_SQL}
             WHERE id = ? AND user_id = ?`,
          )
          .bind(cancelled.id, userId)
          .run();
      }
    }

    // Entitlement restored (migration 0103): clear the reaper's loss stamp so a
    // reactivated user isn't revoked by the next sweep. The Stripe upsert that
    // flipped status→active/trialing already clears it via its ON CONFLICT CASE;
    // this is the belt-and-braces clear at the canonical reactivation point
    // (covers any path that lands here without re-running the upsert).
    await env.DB_CORE
      .prepare(`UPDATE subscriptions SET entitlement_lost_at = NULL, updated_at = ${NOW_SQL} WHERE user_id = ?`)
      .bind(userId)
      .run();

    await env.DB_CORE
      .prepare(
        `UPDATE profiles
         SET reactivated_at = ${NOW_SQL}, reactivation_count = reactivation_count + 1,
             updated_at = ${NOW_SQL}
         WHERE id = ?`,
      )
      .bind(userId)
      .run();
    // reactivated_at isn't a middleware gate column, but bust anyway so the
    // dashboard banner appears on the next request, not after the TTL.
    await invalidateProfileCache(env.KV_CACHE, userId);

    const plaidRow = await env.DB_CORE
      .prepare("SELECT 1 AS hit FROM plaid_items WHERE user_id = ? AND status != 'disconnected' LIMIT 1")
      .bind(userId)
      .first<{ hit: number }>();
    result.needsPlaidReconnect = !plaidRow;

    const countRow = await env.DB_CORE
      .prepare("SELECT reactivation_count FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ reactivation_count: number }>();

    void writeAuditLog(null, {
      userId,
      action:       "subscription.reactivated",
      resourceType: "subscription",
      resourceId:   userId,
      success:      true,
      metadata: {
        reactivation_count:    countRow?.reactivation_count ?? null,
        method:                result.method,
        expired:               result.expired,
        needs_plaid_reconnect: result.needsPlaidReconnect,
      },
    });

    // ── Restore the coaching connection + notify ────────────────────────────
    const pausedConn = await env.DB_CORE
      .prepare(
        `SELECT coach_id FROM coach_connections
         WHERE customer_id = ? AND status = 'active' AND inactive_at IS NOT NULL LIMIT 1`,
      )
      .bind(userId)
      .first<{ coach_id: string }>();
    if (pausedConn?.coach_id) {
      await env.DB_CORE
        .prepare(
          `UPDATE coach_connections
           SET inactive_at = NULL, updated_at = ${NOW_SQL}
           WHERE customer_id = ? AND status = 'active' AND inactive_at IS NOT NULL`,
        )
        .bind(userId)
        .run();
      const clientFirstName = await firstNameOf(env, userId);
      await env.EMAIL_QUEUE
        .send({ type: "client_reactivated", userId: pausedConn.coach_id, clientName: clientFirstName })
        .catch((err: unknown) => log.error("client_reactivated_enqueue_failed", { userId, err }));
    }

    // Household members regain access automatically (owner bundling) — tell them.
    const ownerFirstName = await firstNameOf(env, userId);
    for (const member of await ownedHouseholdMembers(env, userId)) {
      await env.EMAIL_QUEUE
        .send({ type: "household_access_restored", userId: member.id, ownerName: ownerFirstName })
        .catch((err: unknown) => log.error("household_restored_enqueue_failed", { userId, memberId: member.id, err }));
    }
  } catch (err) {
    log.error("reactivation_lifecycle_failed", { userId, err });
  }
  return result;
}
