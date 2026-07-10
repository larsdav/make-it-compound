/**
 * Feature-tier resolution — "is this user on Compound Plus?".
 *
 * Tier (base|plus) is ORTHOGONAL to the app-ACCESS gate (gateForApp), which
 * stays a pure boolean. This resolver is what Plus-only feature gates call
 * (advanced investments, AI Ask, tax exports, advanced analytics, long-range
 * forecast). It is deliberately a SECOND axis on top of access — never threaded
 * through gateForApp, whose bundled-access paths (coach/household/sponsored)
 * have no consumer plan row and so no defined tier.
 *
 * Resolution rules:
 *   1. Own consumer subscription that is access-GRANTING (active/trialing) AND
 *      plan_tier='plus' → 'plus'.
 *   2. Otherwise, if the user is a HOUSEHOLD MEMBER, they inherit the OWNER's
 *      tier — a Plus owner's partner gets Plus too ("partner included").
 *   3. Otherwise 'base'. (Coach-bundled / sponsored users have no Plus sub in
 *      their chain, so they're base unless they buy Plus themselves.)
 *
 * Fast path: the middleware-warmed gate KV cache (sub-gate:<userId>) already
 * carries plan_tier on both the user's own `sub` and, for a member, the
 * `householdOwnerSub` — so on an authenticated request this is a single KV read
 * with NO extra D1 hit. Cold path (cache miss / cron / unwarmed context) reads
 * D1 directly. Tier changes ride the existing gate-cache invalidation (the
 * Paddle webhook busts the key on every consumer write).
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { getCachedGateRows } from "@/lib/subscription";
import { isPlatformAdminById } from "@/lib/auth/require-admin";

export type PlanTier = "base" | "plus";

/** Stable API error code for a Plus-gated surface hit by a base user. Part of
 *  the mobile contract — never rename. */
export const PLUS_REQUIRED_CODE = "plus_required";

/** Minimal shape both the gate-cache rows and the D1 reads satisfy. */
type TierRow = { status: string | null; plan_tier?: string | null } | null;

export interface ResolvePlanTierOptions {
  /**
   * Already-fetched own-subscription row (e.g. mobile boot's gate-critical
   * fanout already read it this request). Presence — even `null`, meaning
   * "fetched, no row" — skips BOTH the KV gate-cache read and the cold D1
   * read for the own sub entirely. Must be provided together with
   * `householdOwnerSub` when the caller wants to skip household resolution
   * too; omit both to preserve the original KV-then-D1 behavior untouched.
   */
  ownSub?: TierRow;
  /** Already-fetched household-owner subscription row, when the caller is a
   *  household member (null/omitted otherwise). Only consulted when `ownSub`
   *  is also provided. */
  householdOwnerSub?: TierRow;
  /** Caller's verified email, when already known — passed through to
   *  `isPlatformAdminById` for its zero-D1 email fast-path. */
  callerEmail?: string | null;
}

/** A sub row confers Plus only when it is BOTH access-granting and Plus tier. */
function isGrantingPlus(row: TierRow): boolean {
  return (
    !!row &&
    (row.status === "active" || row.status === "trialing") &&
    row.plan_tier === "plus"
  );
}

interface TierEnv {
  DB_CORE:   D1Database;
  KV_CACHE?: KVNamespace;
}

/**
 * Resolve a user's effective feature tier. See file header for rules.
 *
 * Platform-admin override (2026-07-06): the single `ADMIN_EMAIL` founder account
 * always resolves to 'plus' regardless of billing — the founder needs every
 * Plus-gated feature even when their own consumer sub is cancelled/absent (they
 * run on the middleware app-access bypass, not a paid row). Same single-account
 * two-signal gate as that bypass; one extra indexed read, taken ONLY when the
 * billing tier would otherwise be 'base', so paid Plus users never pay for it
 * and non-admins are unaffected. Fails closed (→ 'base') on any error.
 *
 * `opts` (2026-07-10) lets a caller that already fetched the relevant rows
 * this request (mobile boot's gate-critical fanout) skip resolveBillingPlanTier's
 * own KV/D1 reads entirely, and lets `isPlatformAdminById` skip ITS D1 read via
 * `callerEmail` — see ResolvePlanTierOptions. Omitting `opts` reproduces the
 * exact prior behavior for every existing call site.
 */
export async function resolvePlanTier(
  userId: string,
  env: TierEnv,
  opts: ResolvePlanTierOptions = {},
): Promise<PlanTier> {
  const billingTier = await resolveBillingPlanTier(userId, env, opts);
  if (billingTier === "plus") return "plus";
  if (await isPlatformAdminById(userId, env, opts.callerEmail).catch(() => false)) return "plus";
  return "base";
}

/** Billing-only tier (own sub → household owner → base), no admin override. */
async function resolveBillingPlanTier(
  userId: string,
  env: TierEnv,
  opts: ResolvePlanTierOptions = {},
): Promise<PlanTier> {
  // Prefetched-row fast path — the caller already read ground truth (own sub
  // + household-owner sub) this request, so this is the FASTEST path: zero
  // I/O, skipping even the KV cache check below. `ownSub` presence (which can
  // legitimately be `null`, meaning "fetched, no row") is the opt-in signal;
  // `householdOwnerSub` defaults to null (not a member / owner has no sub)
  // when the caller didn't supply it.
  if (opts.ownSub !== undefined) {
    if (isGrantingPlus(opts.ownSub)) return "plus";
    if (isGrantingPlus(opts.householdOwnerSub ?? null)) return "plus";
    return "base";
  }

  // Fast path — the gate cache (warmed by middleware) carries both tiers.
  if (env.KV_CACHE) {
    const cached = await getCachedGateRows(env.KV_CACHE, userId);
    if (cached) {
      if (isGrantingPlus(cached.sub)) return "plus";
      if (cached.isHouseholdMember && isGrantingPlus(cached.householdOwnerSub ?? null)) return "plus";
      return "base";
    }
  }

  // Cold path — read ground truth from D1.
  const own = await env.DB_CORE
    .prepare("SELECT status, plan_tier FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ status: string; plan_tier: string }>()
    .catch(() => null);
  if (isGrantingPlus(own)) return "plus";

  // Household member → inherit the owner's tier. The owner_id != self filter
  // makes this return a row ONLY when the caller is a non-owner member.
  const owner = await env.DB_CORE
    .prepare(
      "SELECT s.status AS status, s.plan_tier AS plan_tier " +
      "FROM profiles p " +
      "JOIN households h ON h.id = p.household_id " +
      "LEFT JOIN subscriptions s ON s.user_id = h.owner_id " +
      "WHERE p.id = ? AND h.owner_id != ? LIMIT 1",
    )
    .bind(userId, userId)
    .first<{ status: string | null; plan_tier: string | null }>()
    .catch(() => null);
  if (isGrantingPlus(owner)) return "plus";

  return "base";
}

/** Convenience boolean wrapper. */
export async function isPlusTier(userId: string, env: TierEnv): Promise<boolean> {
  return (await resolvePlanTier(userId, env)) === "plus";
}
