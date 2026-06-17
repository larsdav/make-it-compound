/**
 * Subscription helpers — server-side only.
 *
 *   • ensureSubscription(userId) — idempotently creates a TRIAL_DAYS free
 *     trial row if the user has no subscription.
 *   • getSubscription(userId)    — D1 read of the current row.
 *   • gateForApp(subscription)   — pure function (re-exported from
 *     schemas/domain/subscription).
 *
 * Writes always force first-primary via the createSession wrapper so the
 * caller's own bookmark is bumped on insert.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { createSession } from "@/lib/db";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

export { gateForApp, isPathAlwaysAllowed } from "@/schemas/domain/subscription";
export type { GateDecision } from "@/schemas/domain/subscription";

const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;

export interface Subscription {
  id: string;
  user_id: string;
  billing_customer_ref: string | null;
  billing_subscription_ref: string | null;
  plan: "legacy_free" | "free_trial" | "monthly" | "annual";
  status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
  trial_ends_at: string | null;
  current_period_ends_at: string | null;
  cancelled_at: string | null;
  /** 1 when the customer scheduled a cancel-at-period-end (status stays active). */
  cancel_at_period_end: number;
  /** ISO timestamp the subscription is scheduled to actually end, when set. */
  cancel_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EnsureSubscriptionResult {
  subscription: Subscription;
  created: boolean;
}

// ── Subscription-gate KV cache ───────────────────────────────────────────
//
// Middleware reads both `subscriptions` and `coach_subscriptions` on every
// authenticated portal request to call gateForApp(). At ~100 page loads /
// user / day, 10k MAU = 2M D1 reads/day just for gating. Cache the gate
// inputs for 60s; invalidate explicitly on every write (Paddle webhook
// branches + billing helpers). The cache key is keyed only to userId, so
// rolling over a row to a fresh subscription_id still hits the same key.

export type GateRow = {
  status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
  trial_ends_at: string | null;
  // Only the consumer `sub` carries this (the coach/owner gate rows don't select
  // it). Optional so the same shape covers all three; gateForApp also types it
  // optional and only reads it for the cancel-at-period-end grace window.
  current_period_ends_at?: string | null;
} | null;

export interface GateCacheShape {
  sub:      GateRow;
  coachSub: GateRow;
  // Household-owner bundling inputs (see gateForApp). For owners and solo
  // users these are null/false. Legacy cached entries predating this field
  // deserialize with these undefined — callers must treat that as null/false
  // (the 5 min TTL flushes them shortly regardless).
  householdOwnerSub?: GateRow;
  isHouseholdMember?: boolean;
  // Coach-sponsored seat coverage (sponsored_seats, migration 0100). Same
  // legacy-entry caveat: undefined reads as false. Sponsor/revoke/lapse paths
  // bust the client's gate key via invalidateGateCache.
  sponsorCovered?:    boolean;
  isSponsoredClient?: boolean;
}

const GATE_CACHE_PREFIX = "sub-gate:";
const GATE_CACHE_TTL    = 300; // seconds — invalidated explicitly on every sub change; 5 min is safe

function gateCacheKey(userId: string): string {
  return `${GATE_CACHE_PREFIX}${userId}`;
}

import type { KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "subscription" });

export async function getCachedGateRows(
  kv:     KVNamespace,
  userId: string,
): Promise<GateCacheShape | null> {
  try {
    const raw = await kv.get(gateCacheKey(userId));
    if (!raw) {
      log.debug("gate_cache_miss", { userId });
      return null;
    }
    log.debug("gate_cache_hit", { userId });
    return JSON.parse(raw) as GateCacheShape;
  } catch {
    return null;
  }
}

export async function setCachedGateRows(
  kv:    KVNamespace,
  userId: string,
  rows:  GateCacheShape,
): Promise<void> {
  try {
    await kv.put(gateCacheKey(userId), JSON.stringify(rows), {
      expirationTtl: GATE_CACHE_TTL,
    });
    log.debug("gate_cache_put", { userId, ttl: GATE_CACHE_TTL });
  } catch {
    // Cache write failure is non-fatal — middleware just hits D1 next time.
  }
}

/**
 * Drop the cached gate for a user. Call from every code path that writes
 * subscriptions OR coach_subscriptions. Paddle webhooks, billing helpers,
 * trial bootstrap, manual admin overrides — all must call this.
 */
export async function invalidateGateCache(
  kv:     KVNamespace,
  userId: string,
): Promise<void> {
  try {
    await kv.delete(gateCacheKey(userId));
    log.info("gate_cache_invalidated", { userId });
  } catch {
    // Non-fatal — stale entry will TTL out in <60s.
  }
}

// ── Profile KV cache ──────────────────────────────────────────────────────
//
// Middleware reads the profile row (role + onboarding/deletion gate columns +
// the header-stamped display fields) on EVERY authenticated portal request.
// Cache it for 5 min — every gate-relevant write path busts the key via
// invalidateProfileCache() for immediate consistency; the onboarding redirect
// is additionally guarded by the `mic-onboarding-done` bridge cookie, so a
// stale "not onboarded" entry can never wrongly bounce a user who just
// finished the wizard. Cosmetic columns (name/tz/avatar) tolerate the TTL
// even if a write path forgets to bust.

export interface CachedProfile {
  role:                    string | null;
  onboarding_completed_at: string | null;
  deletion_scheduled_at:   string | null;
  full_name:               string | null;
  preferred_timezone:      string | null;
  avatar_r2_key:           string | null;
  household_id:            string | null;
  // Accepted legal-document versions — read by the middleware re-acceptance
  // gate (lib/legal/reaccept.ts). Nullable: legacy rows / non-coaches. A stale
  // cache lacking these keys reads `undefined`, which the gate treats as
  // "not stale" (never a false re-prompt right after deploy).
  terms_version?:           string | null;
  privacy_version?:         string | null;
  coach_agreement_version?: string | null;
}

const PROFILE_CACHE_PREFIX = "profile:";
const PROFILE_CACHE_TTL    = 300; // seconds — busted explicitly on every profile write; 5 min TTL is the safety net

function profileCacheKey(userId: string): string {
  return `${PROFILE_CACHE_PREFIX}${userId}`;
}

export async function getCachedProfile(
  kv:     KVNamespace,
  userId: string,
): Promise<CachedProfile | null> {
  try {
    const raw = await kv.get(profileCacheKey(userId));
    if (!raw) {
      log.debug("profile_cache_miss", { userId });
      return null;
    }
    log.debug("profile_cache_hit", { userId });
    return JSON.parse(raw) as CachedProfile;
  } catch {
    return null;
  }
}

export async function setCachedProfile(
  kv:      KVNamespace,
  userId:  string,
  profile: CachedProfile,
): Promise<void> {
  try {
    await kv.put(profileCacheKey(userId), JSON.stringify(profile), {
      expirationTtl: PROFILE_CACHE_TTL,
    });
    log.debug("profile_cache_put", { userId, ttl: PROFILE_CACHE_TTL });
  } catch {
    // Non-fatal — middleware just reads D1 next time.
  }
}

/**
 * Drop the cached profile for a user. Call from every path that writes a
 * cached column: role, onboarding_completed_at, deletion_scheduled_at,
 * full_name, preferred_timezone, avatar_r2_key, household_id.
 */
export async function invalidateProfileCache(
  kv:     KVNamespace,
  userId: string,
): Promise<void> {
  try {
    await kv.delete(profileCacheKey(userId));
    log.info("profile_cache_invalidated", { userId });
  } catch {
    // Non-fatal — stale entry TTLs out in <=30s.
  }
}

/**
 * Invalidate the gate cache for a user AND — if that user owns a household —
 * every member of it. Household members ride on the owner's subscription
 * (gateForApp household bundling), so any change to the owner's consumer sub
 * must bust the members' cached gate rows too, or they'd see stale access for
 * up to 60s. Call this instead of `invalidateGateCache` from every path that
 * writes a CONSUMER `subscriptions` row (Paddle webhooks). Coach-sub writes
 * stay on `invalidateGateCache` — coach bundling is unrelated to households.
 */
export async function invalidateHouseholdGateCaches(
  env: { KV_CACHE: KVNamespace; DB_CORE: import("@cloudflare/workers-types").D1Database },
  userId: string,
): Promise<void> {
  await invalidateGateCache(env.KV_CACHE, userId);

  const owned = await env.DB_CORE
    .prepare("SELECT id FROM households WHERE owner_id = ? LIMIT 1")
    .bind(userId)
    .first<{ id: string }>()
    .catch(() => null);
  if (!owned?.id) return;

  const members = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ? LIMIT 20")
    .bind(owned.id)
    .all<{ id: string }>()
    .catch(() => null);

  await Promise.all(
    (members?.results ?? [])
      .map((r) => r.id)
      .filter((id) => id !== userId)
      .map((id) => invalidateGateCache(env.KV_CACHE, id)),
  );
}

const SELECT_COLS =
  "id, user_id, billing_customer_ref, billing_subscription_ref, plan, status, " +
  "trial_ends_at, current_period_ends_at, cancelled_at, " +
  "cancel_at_period_end, cancel_at, created_at, updated_at";

export async function ensureSubscription(userId: string): Promise<EnsureSubscriptionResult> {
  const env = await getEnvAsync();
  const session = createSession(env.DB_CORE, "first-primary");

  const existing = await session.first<Subscription>(
    `SELECT ${SELECT_COLS} FROM subscriptions WHERE user_id = ? LIMIT 1`,
    [userId],
  );
  if (existing) return { subscription: existing, created: false };

  const id = crypto.randomUUID();
  const trialEndsAt = new Date(Date.now() + TRIAL_MS).toISOString();

  try {
    await session.exec(
      `INSERT INTO subscriptions
         (id, user_id, plan, status, trial_ends_at)
       VALUES (?, ?, 'free_trial', 'trialing', ?)`,
      [id, userId, trialEndsAt],
    );
  } catch (err) {
    // Race-condition path: unique(user_id) hit. Re-fetch the winning row.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/unique|constraint/i.test(msg)) throw err;
  }

  const row = await session.first<Subscription>(
    `SELECT ${SELECT_COLS} FROM subscriptions WHERE user_id = ? LIMIT 1`,
    [userId],
  );
  if (!row) throw new Error("ensureSubscription: insert and refetch both failed");
  // Drop any stale "no subscription" gate-cache entry from before the trial
  // bootstrap so the next middleware pass sees the trialing row.
  await invalidateGateCache(env.KV_CACHE, userId);
  return { subscription: row, created: row.id === id };
}

export async function getSubscription(userId: string): Promise<Subscription | null> {
  const env = await getEnvAsync();
  const session = createSession(env.DB_CORE);
  return session.first<Subscription>(
    `SELECT ${SELECT_COLS} FROM subscriptions WHERE user_id = ? LIMIT 1`,
    [userId],
  );
}
