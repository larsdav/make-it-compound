/**
 * Comp (complimentary) subscription grants — the supported way to give an
 * account full app access + Compound Plus with no Paddle subscription.
 *
 * WHY THIS EXISTS
 * ---------------
 * Comping used to mean hand-editing `subscriptions` in prod: set
 * plan='legacy_free', status='active', plan_tier='plus', and NULL out five
 * other columns in the right combination. That works — an active row passes
 * `gateForApp`, `isGrantingPlus` grants Plus, and the Paddle webhook can
 * never touch it because every correlation path keys off
 * `billing_customer_ref` / `billing_subscription_ref` (both NULL on a comp
 * row) — but it leaves a row indistinguishable from a real customer, with no
 * record of who granted it or why, in direct contradiction of the documented
 * "the Paddle webhook is the SOLE writer of `subscriptions`" contract.
 *
 * Migration 0148 adds `comp_reason` / `comp_granted_by` / `comp_granted_at`.
 * The row shape is UNCHANGED (still active/legacy_free/plus), so every
 * existing gate, tier, cron and reaper path keeps working with no edits —
 * the columns only make the row self-describing and auditable, and give the
 * write one correct implementation instead of a remembered ritual.
 *
 * COMP IS ALWAYS PLUS. There is no comp_tier column; `plan_tier` carries it
 * and `grantComp` pins it to 'plus'. If a base-tier comp is ever needed,
 * that's a deliberate product decision, not a parameter to sneak in here.
 *
 * COMP IS LIFETIME until revoked. There is deliberately no expiry column —
 * one that nothing sweeps reads as enforced when it isn't. See 0148's header
 * for where to add it if time-boxing is ever wanted.
 *
 * HOUSEHOLD NOTE: a comp on a household OWNER covers every member through
 * the existing household bundle (schemas/domain/subscription.ts:gateForApp),
 * so comping the owner is strictly better than comping members one by one.
 *
 * Behavior + invariants: specs/subscriptions-and-billing.md §Comp grants.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { createSession } from "@/lib/db";
import { invalidateGateCache } from "@/lib/subscription";
import { logger } from "@/lib/log";

const log = logger.child({ module: "billing.comp" });

/** A comp row is always this plan + tier. Never parameterize these. */
export const COMP_PLAN = "legacy_free" as const;
export const COMP_TIER = "plus" as const;

/**
 * Stable error codes. Admin-only today, but they follow the same
 * never-rename rule as every other code in the app (lib/api/errors.ts).
 */
export const COMP_ERROR_CODES = {
  /** Target has a live Paddle subscription — comping would strand it. */
  hasPaidSubscription: "has_paid_subscription",
  /** Revoke target isn't a comp row; refusing to touch a real subscription. */
  notComped: "not_comped",
  /** No such user. */
  noProfile: "no_profile",
  /** A reason string is mandatory — an unexplained comp is the thing we're fixing. */
  reasonRequired: "reason_required",
} as const;

export type CompErrorCode = (typeof COMP_ERROR_CODES)[keyof typeof COMP_ERROR_CODES];

export interface CompEnv {
  DB_CORE:   D1Database;
  KV_CACHE?: KVNamespace;
}

export interface CompGrant {
  userId:    string;
  reason:    string;
  grantedBy: string | null;
  grantedAt: string | null;
}

/** Row shape the predicate below needs — any SELECT that includes comp_reason. */
export interface CompFlagRow {
  comp_reason: string | null;
}

/**
 * The canonical "is this a comp row?" predicate. `comp_reason IS NOT NULL`
 * is the flag — never infer comp from plan='legacy_free' alone (that value
 * predates comping and could legitimately mean a real grandfathered plan).
 */
export function isCompRow(row: CompFlagRow | null | undefined): boolean {
  return !!row?.comp_reason;
}

/** Read a user's comp grant, or null when they aren't comped. */
export async function getCompGrant(env: CompEnv, userId: string): Promise<CompGrant | null> {
  const row = await createSession(env.DB_CORE).first<{
    comp_reason:     string | null;
    comp_granted_by: string | null;
    comp_granted_at: string | null;
  }>(
    "SELECT comp_reason, comp_granted_by, comp_granted_at FROM subscriptions WHERE user_id = ? LIMIT 1",
    [userId],
  );
  if (!isCompRow(row) || !row) return null;
  return {
    userId,
    reason:    row.comp_reason ?? "",
    grantedBy: row.comp_granted_by,
    grantedAt: row.comp_granted_at,
  };
}

export type CompResult =
  | { ok: true }
  | { ok: false; code: CompErrorCode; error: string };

/**
 * Grant a comp: full app access + Plus, no Paddle subscription, until
 * revoked. Idempotent — re-granting an existing comp just refreshes the
 * reason/grantor.
 *
 * REFUSES when the target has a live Paddle subscription
 * (`billing_subscription_ref` set on a non-cancelled row): overwriting that
 * row would leave Paddle still billing a subscription the app no longer
 * knows about. Cancel it in Paddle first and let the webhook land, then comp.
 * A CANCELLED row that still carries stale refs is fine to take over — the
 * refs are cleared here, which is also what keeps the webhook from ever
 * correlating this row again.
 *
 * Callers must audit + revalidate; this helper owns the D1 write and the
 * gate-cache bust only.
 */
export async function grantComp(
  env: CompEnv,
  input: { userId: string; reason: string; adminId: string },
): Promise<CompResult> {
  const reason = input.reason.trim();
  if (!reason) {
    return { ok: false, code: COMP_ERROR_CODES.reasonRequired, error: "A reason is required." };
  }

  const session = createSession(env.DB_CORE, "first-primary");

  const profile = await session.first<{ id: string }>(
    "SELECT id FROM profiles WHERE id = ? LIMIT 1",
    [input.userId],
  );
  if (!profile) {
    return { ok: false, code: COMP_ERROR_CODES.noProfile, error: "No such user." };
  }

  const existing = await session.first<{
    billing_subscription_ref: string | null;
    status: string;
    comp_reason: string | null;
  }>(
    "SELECT billing_subscription_ref, status, comp_reason FROM subscriptions WHERE user_id = ? LIMIT 1",
    [input.userId],
  );

  if (
    existing?.billing_subscription_ref &&
    existing.status !== "cancelled" &&
    !isCompRow(existing)
  ) {
    return {
      ok:    false,
      code:  COMP_ERROR_CODES.hasPaidSubscription,
      error: "This user has a live Paddle subscription. Cancel it in Paddle first, then comp them.",
    };
  }

  const now = new Date().toISOString();

  // Single statement covers both create and take-over. The ON CONFLICT arm
  // writes EVERY column that could otherwise strand this row in a
  // half-cancelled state — the exact set that had to be remembered by hand:
  // refs (so the webhook can never correlate it), the three trial/period
  // stamps, both cancel columns, and entitlement_lost_at (leave it set and
  // the daily reaper eventually revokes the user's Plaid items).
  await session.exec(
    `INSERT INTO subscriptions
       (id, user_id, billing_customer_ref, billing_subscription_ref,
        plan, plan_tier, status, trial_ends_at, current_period_ends_at,
        cancelled_at, cancel_at, cancel_at_period_end, entitlement_lost_at,
        comp_reason, comp_granted_by, comp_granted_at, created_at, updated_at)
     VALUES (?, ?, NULL, NULL, ?, ?, 'active', NULL, NULL, NULL, NULL, 0, NULL, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       billing_customer_ref     = NULL,
       billing_subscription_ref = NULL,
       plan                     = excluded.plan,
       plan_tier                = excluded.plan_tier,
       status                   = 'active',
       trial_ends_at            = NULL,
       current_period_ends_at   = NULL,
       cancelled_at             = NULL,
       cancel_at                = NULL,
       cancel_at_period_end     = 0,
       entitlement_lost_at      = NULL,
       comp_reason              = excluded.comp_reason,
       comp_granted_by          = excluded.comp_granted_by,
       comp_granted_at          = COALESCE(subscriptions.comp_granted_at, excluded.comp_granted_at),
       updated_at               = excluded.updated_at`,
    [crypto.randomUUID(), input.userId, COMP_PLAN, COMP_TIER, reason, input.adminId, now, now, now],
  );

  if (env.KV_CACHE) await invalidateGateCache(env.KV_CACHE, input.userId).catch(() => {});
  log.info("comp_granted", { userId: input.userId, adminId: input.adminId });
  return { ok: true };
}

/**
 * Revoke a comp. Flips the row to cancelled and clears the comp columns, so
 * the user falls back to whatever other coverage they have (household,
 * sponsored seat, coach bundle) or is gated out.
 *
 * REFUSES on a non-comp row — this must never be able to cancel a real
 * paying customer.
 *
 * Access-only by design: this does NOT run `applyCancellationLifecycle`
 * (which stamps budget_setup, moves the method to profiles.last_active_method
 * and sends churn email). A comp ending is an internal accounting change, not
 * a customer churn event, and firing winback email at a comped account would
 * be wrong. Run the lifecycle by hand if a given revoke genuinely warrants it.
 */
export async function revokeComp(
  env: CompEnv,
  input: { userId: string; adminId: string },
): Promise<CompResult> {
  const session = createSession(env.DB_CORE, "first-primary");
  const now = new Date().toISOString();

  const result = await session.exec(
    `UPDATE subscriptions
        SET status              = 'cancelled',
            cancelled_at        = ?,
            entitlement_lost_at = ?,
            comp_reason         = NULL,
            comp_granted_by     = NULL,
            comp_granted_at     = NULL,
            updated_at          = ?
      WHERE user_id = ? AND comp_reason IS NOT NULL`,
    [now, now, now, input.userId],
  );

  const changed = ((result.meta as { changes?: number } | undefined)?.changes ?? 0) > 0;
  if (!changed) {
    return {
      ok:    false,
      code:  COMP_ERROR_CODES.notComped,
      error: "This user is not comped — refusing to modify a real subscription.",
    };
  }

  if (env.KV_CACHE) await invalidateGateCache(env.KV_CACHE, input.userId).catch(() => {});
  log.info("comp_revoked", { userId: input.userId, adminId: input.adminId });
  return { ok: true };
}
