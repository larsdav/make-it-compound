/**
 * Household membership helpers.
 *
 * A household groups 2-6 users under a shared financial view. The owner
 * creates the household, invites partners by email, and can remove members.
 * Members share read-only access to the owner's dashboard data (the combined
 * household view) via the existing /app experience with a "household" context.
 *
 * Architecture note:
 *   - Each profile keeps its own user_id — data is NOT merged in D1.
 *   - The household view queries WHERE user_id IN (all household member ids)
 *     for summary data (balances, spend totals).
 *   - Full transaction/budget access remains per-user unless the member also
 *     goes through Plaid link themselves (separate Plaid Items).
 */

import { cache } from "react";
import type { CompoundEnv } from "@/lib/db/env";
import { trackedSend, emailChrome, emailBtn } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { sha256Hex } from "@/lib/crypto";
import { invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { invalidateGateCache, invalidateProfileCache } from "@/lib/subscription";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import type { HouseholdInviteErrorCode } from "@/lib/api/errors";

const log = logger.child({ module: "lib.household" });

/**
 * Hard ceiling on household size, INCLUDING the owner. Today: one owner + one
 * partner (a couple) = 2.
 *
 * This is load-bearing for unit economics, not just UX: every member rides on
 * the owner's single subscription (see gateForApp household bundling) but can
 * link their own Plaid Items, so cost scales per-member while revenue does
 * not. An uncapped household inverts the margin (a 20-person "household" at
 * ~4 accounts each ≈ $24/mo Plaid against one $9.99 sub). Enforce at BOTH the
 * invite path AND the redemption path — invite-time alone is bypassable by
 * interleaving invites and redemptions.
 *
 * Set to 2 (2026-06-24) — the per-household Plaid breakeven sits around the
 * 3rd–4th member (~$0.47/account × ~5 accounts/member + per-member infra vs
 * ~$10.90 net/sub), so a 6-person household lost ~$7/mo. "Household budgeting"
 * is a couple for ~95% of users, so a 2-person ceiling protects margin with no
 * cost to the common case. Larger families become a future PAID expansion
 * ("add a member for $X/seat", mirroring the coach seat-overage machinery) —
 * raise this only once that per-seat billing exists, or households go negative
 * again. Enforced at invite/redeem time, so raising/lowering it never kicks an
 * existing member; it only governs NEW invites.
 */
export const MAX_HOUSEHOLD_MEMBERS = 2;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export interface HouseholdMember {
  id:         string;  // profiles.id
  email:      string;
  fullName:   string | null;
  avatarKey:  string | null;  // profiles.avatar_r2_key
  role:       "owner" | "member";
  joinedAt:   string;  // ISO 8601
}

export interface HouseholdRow {
  id:        string;
  name:      string | null;
  owner_id:  string;
  created_at: string;
}

/**
 * Retrieve the household the user belongs to.
 *
 * Single source of truth: `profiles.household_id`. Both owners and
 * members have this column populated — owners since `ensureHousehold`
 * sets it at creation time, members since `redeemHouseholdInvitation`
 * sets it on acceptance. A null value means the user is NOT in any
 * household, including not as an owner.
 *
 * Earlier versions queried via `households.owner_id = ?` OR
 * `profiles.household_id = ?`, which let an owner whose profile row
 * had `household_id=NULL` still see their household — confusing
 * because "household_id IS NULL" no longer actually meant "in no
 * household." Owners had implicitly been tracked separately from
 * members. Migration 0009 backfills `profiles.household_id` for any
 * existing owner whose row was missing it.
 */
export async function getUserHousehold(
  userId: string,
  env:    CompoundEnv,
): Promise<HouseholdRow | null> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT h.id, h.name, h.owner_id, h.created_at
       FROM households h
       JOIN profiles p ON p.household_id = h.id
       WHERE p.id = ?
       LIMIT 1`,
    )
    .bind(userId)
    .first<HouseholdRow>();
  return row ?? null;
}

/** All confirmed members (owner + accepted invitees) of a household. */
export async function getHouseholdMembers(
  householdId: string,
  env:         CompoundEnv,
): Promise<HouseholdMember[]> {
  // Owners + members both have profiles.household_id set, so a single
  // filter covers everyone.
  const rows = await env.DB_CORE
    .prepare(
      `SELECT p.id, p.full_name, p.avatar_r2_key, h.owner_id, p.created_at
       FROM profiles p
       JOIN households h ON h.id = p.household_id
       WHERE p.household_id = ?
       ORDER BY p.created_at`,
    )
    .bind(householdId)
    .all<{ id: string; full_name: string | null; avatar_r2_key: string | null; owner_id: string; created_at: string }>();

  return (rows.results ?? []).map((r) => ({
    id:        r.id,
    email:     "", // caller must join profiles.email from Supabase if needed
    fullName:  r.full_name,
    avatarKey: r.avatar_r2_key,
    role:      r.id === r.owner_id ? "owner" : "member",
    joinedAt:  r.created_at,
  }));
}

/**
 * Create a new household owned by this user (idempotent).
 *
 * Sets BOTH `households.owner_id` AND `profiles.household_id` +
 * `profiles.household_role = 'owner'` so the owner's profile row is
 * consistent with member rows (single source of truth — see
 * getUserHousehold for the rationale). Owner-also-on-profiles makes
 * "household_id IS NULL" reliably mean "not in any household."
 */
export async function ensureHousehold(
  userId:  string,
  name:    string | null,
  env:     CompoundEnv,
): Promise<string> {
  const existing = await env.DB_CORE
    .prepare("SELECT id FROM households WHERE owner_id = ? LIMIT 1")
    .bind(userId)
    .first<{ id: string }>();
  if (existing) {
    // Self-heal: if the owner's profile.household_id is somehow still
    // null (e.g. row created by an older version of this function),
    // fix it now. Cheap and idempotent.
    await env.DB_CORE
      .prepare(
        `UPDATE profiles
            SET household_id   = ?,
                household_role = 'owner',
                updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`,
      )
      .bind(existing.id, userId)
      .run();
    // household_id is a cached profile column — bust the per-request profile
    // cache so the middleware doesn't serve a stale (null) household_id.
    await invalidateProfileCache(env.KV_CACHE, userId);
    return existing.id;
  }

  const id = crypto.randomUUID();
  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare("INSERT INTO households (id, name, owner_id) VALUES (?, ?, ?)")
      .bind(id, name ?? null, userId),
    env.DB_CORE
      .prepare(
        `UPDATE profiles
            SET household_id   = ?,
                household_role = 'owner',
                updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`,
      )
      .bind(id, userId),
  ]);
  await invalidateHouseholdScopeCache([userId], env);
  // household_id is a cached profile column (CLAUDE.md contract) — bust it too.
  await invalidateProfileCache(env.KV_CACHE, userId);
  return id;
}

export interface InviteResult {
  ok:     boolean;
  reason?: string;
  /** Stable machine-readable slug (Gap 7) — clients and the post-login
   *  redemption banner branch on this, never on `reason` text. */
  code?:  HouseholdInviteErrorCode;
}

/**
 * Invite a partner to join the household. Creates or reuses the household
 * record, then sends an email with a 7-day accept link.
 *
 * Rate limit: 5 pending invitations per household max.
 */
export async function createHouseholdInvitation(
  ownerId:       string,
  ownerEmail:    string,
  ownerName:     string | null,
  invitedEmail:  string,
  householdName: string | null,
  env:           CompoundEnv,
): Promise<InviteResult> {
  // Can't invite yourself
  if (invitedEmail.toLowerCase() === ownerEmail.toLowerCase()) {
    return { ok: false, reason: "You cannot invite yourself.", code: "self_invite" };
  }

  const householdId = await ensureHousehold(ownerId, householdName, env);

  // Check pending invitation count (cap at 5 outstanding)
  const pendingCount = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS cnt FROM household_invitations
       WHERE household_id = ? AND accepted_at IS NULL AND expires_at > ?`,
    )
    .bind(householdId, new Date().toISOString())
    .first<{ cnt: number }>();

  if ((pendingCount?.cnt ?? 0) >= 5) {
    return { ok: false, reason: "Too many pending invitations. Revoke one before sending another.", code: "too_many_pending" };
  }

  // Reject if the household is already at capacity. Counts non-owner members;
  // the owner is the +1, so the non-owner cap is MAX_HOUSEHOLD_MEMBERS - 1.
  // NOTE: this is a pre-flight check only — redeemHouseholdInvitation re-checks
  // at acceptance time, since pending invites don't count here and could
  // otherwise overshoot the cap.
  const memberCount = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS cnt FROM profiles
       WHERE household_id = ? AND id != ?`,
    )
    .bind(householdId, ownerId)
    .first<{ cnt: number }>();
  if ((memberCount?.cnt ?? 0) >= MAX_HOUSEHOLD_MEMBERS - 1) {
    return { ok: false, reason: `Household is full (max ${MAX_HOUSEHOLD_MEMBERS} including you).`, code: "household_full" };
  }

  const token     = crypto.randomUUID().replace(/-/g, "");
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const inviteId  = crypto.randomUUID();

  await env.DB_CORE
    .prepare(
      `INSERT INTO household_invitations
         (id, household_id, invited_email, invited_by, token, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(inviteId, householdId, invitedEmail.toLowerCase(), ownerId, tokenHash, expiresAt)
    .run();

  const inviteUrl = `${SITE_URL}/signup?household_invite=${token}`;
  const senderLabel = ownerName ?? ownerEmail;

  await trackedSend({
    to:      invitedEmail,
    subject: `${senderLabel} invited you to their household on Compound`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">${escapeHtml(senderLabel)} invited you to Compound</h1>
      <p style="margin:0 0 22px;font-size:15px;color:#5B7567;line-height:1.65">
        ${escapeHtml(senderLabel)} uses Compound to track their family budget and wants you to join their household so you can both stay on the same financial page.
      </p>
      <div style="text-align:center">${emailBtn(inviteUrl, "Accept invitation →", "gold")}</div>
      <p style="margin:26px 0 0;font-size:12px;color:#A8B5AF;text-align:center;line-height:1.6">This link expires in 7 days. If you didn&apos;t expect this, you can safely ignore it.</p>`,
    ).trim(),
  });

  trackEvent(env, "household.invite_sent", { owner_id: ownerId });
  return { ok: true };
}

/**
 * Redeem a household invitation token. Called from /auth/callback when a
 * `household_invite` cookie is present after magic-link auth.
 */
export async function redeemHouseholdInvitation(
  token:  string,
  userId: string,
  env:    CompoundEnv,
): Promise<InviteResult> {
  const tokenHash = await sha256Hex(token);
  const inv = await env.DB_CORE
    .prepare(
      `SELECT id, household_id, invited_by, expires_at, accepted_at, created_at
       FROM household_invitations
       WHERE token = ? LIMIT 1`,
    )
    .bind(tokenHash)
    .first<{ id: string; household_id: string; invited_by: string; expires_at: string; accepted_at: string | null; created_at: string }>();

  if (!inv) return { ok: false, reason: "Invalid invitation token.", code: "invalid_token" };
  if (inv.accepted_at) return { ok: false, reason: "Invitation already redeemed.", code: "already_redeemed" };
  if (new Date(inv.expires_at) < new Date()) {
    // Expected lifecycle event, not an error — audit only (Gap 7), so support
    // can see "user clicked a dead link" without a Sentry issue.
    const { auditAction } = await import("@/lib/audit");
    void auditAction({
      userId,
      action:       "household.invite_expired",
      resourceType: "household",
      resourceId:   inv.household_id,
      success:      false,
      metadata:     { invitation_id: inv.id, expired_at: inv.expires_at },
    });
    return { ok: false, reason: "Invitation has expired.", code: "expired" };
  }
  if (inv.invited_by === userId) return { ok: false, reason: "Owner cannot accept their own invitation.", code: "own_invite" };

  // One household at a time (Gap 7): a user already sharing a budget can't
  // silently hop households by redeeming a second invite — they must leave
  // their current household first.
  const existing = await env.DB_CORE
    .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ household_id: string | null }>();
  if (existing?.household_id && existing.household_id !== inv.household_id) {
    return { ok: false, reason: "You're already in a household.", code: "already_in_household" };
  }

  // Capacity re-check (the real enforcement point — see MAX_HOUSEHOLD_MEMBERS).
  // The invite-time check counts current members, but pending invites don't
  // count there, so an owner can issue more invites than slots and overshoot
  // by interleaving invites + redemptions. Count ALL profiles in the household
  // (owner included) and reject once full. Not atomic against concurrent
  // redemptions, but a single-digit cap makes any race overshoot harmless.
  const occupancy = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS cnt FROM profiles WHERE household_id = ?")
    .bind(inv.household_id)
    .first<{ cnt: number }>();
  if ((occupancy?.cnt ?? 0) >= MAX_HOUSEHOLD_MEMBERS) {
    return { ok: false, reason: `This household is full (max ${MAX_HOUSEHOLD_MEMBERS} members).` };
  }

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `UPDATE household_invitations
         SET accepted_at = ?, accepted_by = ?
         WHERE id = ?`,
      )
      .bind(new Date().toISOString(), userId, inv.id),
    env.DB_CORE
      .prepare("UPDATE profiles SET household_id = ?, household_role = 'member' WHERE id = ?")
      .bind(inv.household_id, userId),
  ]);

  // Migrate the new member's existing custom categories into the household
  // scope so both members can use them immediately without re-creating.
  await syncCustomCategoriesOnHouseholdJoin(userId, inv.household_id, env);

  // Bust the scope cache for the new member AND every existing member —
  // they all need to see the larger household on their next page render.
  const { results: members } = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ?")
    .bind(inv.household_id)
    .all<{ id: string }>();
  await invalidateHouseholdScopeCache(
    (members ?? []).map((m) => m.id),
    env,
  );
  // Bust category caches for all members so the synced categories appear
  // immediately on everyone's next render.
  await invalidateCategoriesForHousehold(inv.household_id, env);

  // Bust the new member's gate cache so they immediately pick up the owner's
  // subscription bundling (household coverage) on their next request. The
  // profile cache holds household_id, which the middleware member-bundling
  // gate reads — bust it too so the join takes effect without a 30s lag.
  await invalidateGateCache(env.KV_CACHE, userId);
  await invalidateProfileCache(env.KV_CACHE, userId);

  // Cancel the new member's own consumer Paddle subscription at period end —
  // they're now covered by the household owner's plan and would otherwise
  // double-pay. cancel_at_period_end lets the current paid period run out
  // before billing stops; the Paddle webhook flips the D1 row to 'cancelled'
  // when the period ends. Free-trial rows have no billing_subscription_ref so
  // they're skipped. Best-effort: household join succeeds even if the cancel fails.
  try {
    const memberSub = await env.DB_CORE
      .prepare(
        "SELECT billing_subscription_ref, status FROM subscriptions WHERE user_id = ? LIMIT 1",
      )
      .bind(userId)
      .first<{ billing_subscription_ref: string | null; status: string }>();

    if (
      memberSub?.billing_subscription_ref &&
      (memberSub.status === "active" || memberSub.status === "trialing")
    ) {
      const { getBillingProvider } = await import("@/lib/billing");
      await getBillingProvider().scheduleCancelAtPeriodEnd(memberSub.billing_subscription_ref);
    }
  } catch (err) {
    log.warn("household_join_billing_cancel_failed", { userId, err });
  }

  const sentMs = Date.parse(inv.created_at);
  trackEvent(env, "household.invite_accepted", {
    owner_id:        inv.invited_by,
    partner_id:      userId,
    hours_to_accept: Number.isFinite(sentMs)
      ? Math.max(0, Math.round((Date.now() - sentMs) / 3_600_000))
      : 0,
  });

  return { ok: true };
}

/**
 * When a new member joins a household, migrate their existing per-user
 * custom categories into the household scope so both members can use
 * them without re-creating them.
 *
 * Only non-system expense/income categories are synced. Categories whose
 * name already exists in the household pool (case-insensitive) are left
 * as user-scoped to avoid duplicate entries (e.g. the default "Groceries"
 * both members have).
 */
async function syncCustomCategoriesOnHouseholdJoin(
  newMemberId: string,
  householdId: string,
  env:         CompoundEnv,
): Promise<void> {
  const { results: memberCats } = await env.DB_CORE
    .prepare(
      `SELECT id, name FROM categories
       WHERE user_id = ? AND kind IN ('expense','income')
         AND household_id IS NULL`,
    )
    .bind(newMemberId)
    .all<{ id: string; name: string }>();

  if (!memberCats?.length) return;

  const { results: existingCats } = await env.DB_CORE
    .prepare(
      `SELECT UPPER(TRIM(name)) AS n FROM categories WHERE household_id = ?`,
    )
    .bind(householdId)
    .all<{ n: string }>();

  const taken = new Set((existingCats ?? []).map((c) => c.n));
  const toSync = memberCats.filter((c) => !taken.has(c.name.trim().toUpperCase()));

  if (!toSync.length) return;

  await env.DB_CORE.batch(
    toSync.map((c) =>
      env.DB_CORE
        .prepare("UPDATE categories SET household_id = ? WHERE id = ?")
        .bind(householdId, c.id),
    ),
  );
}

/** Remove a member from a household. `removedBy` only affects analytics:
 *  "owner" = the owner removed them (DELETE /api/household/members),
 *  "self" = the member left (POST /api/household/leave). */
export async function removeHouseholdMember(
  memberId:    string,
  householdId: string,
  env:         CompoundEnv,
  removedBy:   "owner" | "self" = "owner",
): Promise<void> {
  // Snapshot membership BEFORE the update so we can invalidate every
  // affected user's scope cache — the removed member AND everyone who
  // remains (their household just shrunk).
  const { results: before } = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ?")
    .bind(householdId)
    .all<{ id: string }>();

  await env.DB_CORE
    .prepare("UPDATE profiles SET household_id = NULL, household_role = 'member' WHERE id = ? AND household_id = ?")
    .bind(memberId, householdId)
    .run();

  await invalidateHouseholdScopeCache(
    (before ?? []).map((m) => m.id),
    env,
  );

  // Bust the removed member's gate + profile cache so they immediately lose
  // the owner's subscription bundling (household_id cleared) — re-gated on
  // their own sub on the next request.
  await invalidateGateCache(env.KV_CACHE, memberId);
  await invalidateProfileCache(env.KV_CACHE, memberId);

  // Tenure from the member's accepted invitation; null when no invitation
  // row exists (pre-invitation-system memberships). Best-effort analytics —
  // never blocks the removal.
  try {
    const [owner, invite] = await Promise.all([
      env.DB_CORE
        .prepare("SELECT owner_id FROM households WHERE id = ? LIMIT 1")
        .bind(householdId)
        .first<{ owner_id: string }>(),
      env.DB_CORE
        .prepare(
          `SELECT accepted_at FROM household_invitations
           WHERE household_id = ? AND accepted_by = ? AND accepted_at IS NOT NULL
           ORDER BY accepted_at DESC LIMIT 1`,
        )
        .bind(householdId, memberId)
        .first<{ accepted_at: string }>(),
    ]);
    if (owner) {
      const joinedMs = invite ? Date.parse(invite.accepted_at) : NaN;
      const daysAsHousehold = Number.isFinite(joinedMs)
        ? Math.max(0, Math.round((Date.now() - joinedMs) / 86_400_000))
        : null;
      trackEvent(
        env,
        removedBy === "self" ? "household.partner_left" : "household.partner_removed",
        { owner_id: owner.owner_id, days_as_household: daysAsHousehold },
      );
    }
  } catch (err) {
    log.warn("partner_removed_event_failed", { memberId, err });
  }
}

/**
 * The set of user ids a household-aware READ query should fetch from.
 *
 *   - `userIds`  : all members' profile ids, including the caller. The
 *                  caller is always included even if they have no
 *                  household (returns just `[userId]`).
 *   - `isShared` : true when the caller is in a household with >1 member.
 *   - `ownerId`  : the household owner's id, or null when not in a
 *                  household. Useful for labelling "Larsen Family" type
 *                  scopes in the UI.
 *
 * Use for READ queries that should show combined household data
 * (dashboard balances, transaction feed, accounts list, categories the
 * member can match transactions against). MUTATIONS must continue to
 * key off the caller's own id — members must not be able to edit the
 * owner's records, and the audit log must blame the actual actor.
 */
export interface HouseholdReadScope {
  userIds:  string[];
  isShared: boolean;
  ownerId:  string | null;
  /** The caller's `profiles.household_id`, or null when solo. Cached
   *  alongside the scope so `getHouseholdKey` (used by recurring cache
   *  keys, sync rule lookups, etc.) reads from KV instead of issuing its
   *  own `profiles` D1 lookup on every call. */
  householdId: string | null;
}

// 5 min TTL — household membership changes are rare (joins/leaves/transfers
// are user-initiated events that go through explicit mutation paths, all of
// which call invalidateHouseholdScopeCache). The TTL is the safety net for
// "what if invalidation is missed on some path we haven't found yet" — a
// stale scope at worst hides a newly-joined member's data for 5 min.
const SCOPE_CACHE_TTL_S = 5 * 60;

function scopeCacheKey(userId: string): string {
  return `household:scope:${userId}`;
}

// Wrapped in React.cache so repeat calls within a single server render
// (the page top + the several detectors/helpers that each re-resolve scope)
// share one result instead of re-reading KV/D1. Outside a request scope
// (cron, queue consumer, middleware) cache() is a transparent pass-through,
// so background paths behave exactly as before.
export const getHouseholdReadScope = cache(async function getHouseholdReadScope(
  userId: string,
  env:    CompoundEnv,
): Promise<HouseholdReadScope> {
  const cacheKey = scopeCacheKey(userId);
  const cached = await env.KV_CACHE.get(cacheKey).catch(() => null);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as Partial<HouseholdReadScope>;
      // Entries written before `householdId` was added to the shape lack
      // the field — treat those as a miss so the field is populated rather
      // than served as `undefined` (which would mis-key household callers).
      if (parsed && Array.isArray(parsed.userIds) && "householdId" in parsed) {
        log.debug("household_scope_cache_hit", { userId, memberCount: parsed.userIds.length, isShared: parsed.isShared });
        return parsed as HouseholdReadScope;
      }
    } catch {
      // malformed — fall through and recompute
    }
  }
  log.debug("household_scope_cache_miss", { userId });

  const profile = await env.DB_CORE
    .prepare(
      `SELECT p.household_id, h.owner_id
         FROM profiles p
         LEFT JOIN households h ON h.id = p.household_id
        WHERE p.id = ?
        LIMIT 1`,
    )
    .bind(userId)
    .first<{ household_id: string | null; owner_id: string | null }>();

  let scope: HouseholdReadScope;
  if (!profile?.household_id) {
    scope = { userIds: [userId], isShared: false, ownerId: null, householdId: null };
  } else {
    const members = await env.DB_CORE
      .prepare("SELECT id FROM profiles WHERE household_id = ? LIMIT 20")
      .bind(profile.household_id)
      .all<{ id: string }>();
    const ids = (members.results ?? []).map((r) => r.id);
    // Defensive — always include the caller even if a stale view leaves
    // them out of the membership list. Avoids a "you can't see your own
    // data" failure mode if anything else is wrong.
    if (!ids.includes(userId)) ids.push(userId);
    scope = { userIds: ids, isShared: ids.length > 1, ownerId: profile.owner_id, householdId: profile.household_id };
  }

  await env.KV_CACHE.put(cacheKey, JSON.stringify(scope), { expirationTtl: SCOPE_CACHE_TTL_S })
    .catch(() => undefined);
  log.debug("household_scope_cache_put", { userId, memberCount: scope.userIds.length, isShared: scope.isShared, ttl: SCOPE_CACHE_TTL_S });
  return scope;
});

/**
 * Bust the cached scope for every affected user. Call from any mutation
 * that changes household membership: create, accept invite, remove member,
 * transfer ownership. Cheap — KV deletes are fire-and-forget.
 */
export async function invalidateHouseholdScopeCache(
  userIds: string[],
  env:     CompoundEnv,
): Promise<void> {
  if (userIds.length === 0) return;
  await Promise.all(
    userIds.map((id) => env.KV_CACHE.delete(scopeCacheKey(id)).catch(() => undefined)),
  );
  log.info("household_scope_cache_invalidated", { userIds: userIds.length });
}

/**
 * Batch "household members for many users" — returns a Map from each input
 * userId to the full list of user_ids in that user's household (self always
 * included). Solo users map to `[userId]`. Two D1 reads total (one to resolve
 * each input user's household_id, one to fan those out to members), chunked
 * under D1's ~100 bound-param limit — vs N× getHouseholdReadScope calls.
 *
 * Use when a cross-user surface must expand a SET of users to their
 * households at once (e.g. the coach roster aggregating each client's
 * household spend). For a single user prefer getHouseholdReadScope (KV-cached).
 */
export async function getHouseholdMembersForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (userIds.length === 0) return out;

  const CHUNK = 90;
  const ids = [...new Set(userIds)];

  // 1) Resolve each input user's household_id.
  const householdByUser = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const ph = slice.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id, household_id FROM profiles WHERE id IN (${ph})`)
      .bind(...slice)
      .all<{ id: string; household_id: string | null }>();
    for (const r of results ?? []) householdByUser.set(r.id, r.household_id);
  }

  // 2) Fan the distinct household_ids out to their members.
  const membersByHousehold = new Map<string, string[]>();
  const householdIds = [...new Set([...householdByUser.values()].filter((h): h is string => !!h))];
  for (let i = 0; i < householdIds.length; i += CHUNK) {
    const slice = householdIds.slice(i, i + CHUNK);
    const ph = slice.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id, household_id FROM profiles WHERE household_id IN (${ph})`)
      .bind(...slice)
      .all<{ id: string; household_id: string }>();
    for (const r of results ?? []) {
      const list = membersByHousehold.get(r.household_id) ?? [];
      list.push(r.id);
      membersByHousehold.set(r.household_id, list);
    }
  }

  // 3) Map each requested user → their household members (self always in).
  for (const uid of ids) {
    const hid = householdByUser.get(uid) ?? null;
    const members = hid ? (membersByHousehold.get(hid) ?? []) : [];
    const list = members.includes(uid) ? [...members] : [...members, uid];
    out.set(uid, list.length > 0 ? list : [uid]);
  }
  return out;
}

/** Build a `WHERE … IN (?, ?, ?)` clause + bind list from a scope. */
export function householdScopeSql(
  scope:  HouseholdReadScope,
  column: string,
): { whereClause: string; binds: string[] } {
  const placeholders = scope.userIds.map(() => "?").join(",");
  return {
    whereClause: `${column} IN (${placeholders})`,
    binds:       scope.userIds,
  };
}

/**
 * Returns the user's `household_id` (for shared resources like budgets,
 * goals, debts) or `null` if the user is solo.
 *
 * Resources keyed on household scope use this rule:
 *   - row.household_id IS NOT NULL → readable + editable by every member
 *     of that household. `user_id` is preserved as a creator/audit field.
 *   - row.household_id IS NULL → owned solely by `user_id` (legacy / solo
 *     user). Pre-migration rows for solo users stay this way forever.
 *
 * Lookup logic mirrors getHouseholdReadScope: profile.household_id is the
 * single source of truth.
 */
export async function getHouseholdKey(
  userId: string,
  env:    CompoundEnv,
): Promise<{ householdId: string | null }> {
  // Reads from the KV-cached read scope (5 min TTL, busted on every
  // membership mutation via invalidateHouseholdScopeCache) instead of
  // issuing its own `profiles` lookup. This used to be an uncached D1 read
  // on every call — and it's called inside the recurring cache-key builder
  // BEFORE the recurring KV cache is even checked, so a dashboard/forecast
  // render paid 1-2 avoidable `profiles` reads per load even on a cache hit.
  const scope = await getHouseholdReadScope(userId, env);
  return { householdId: scope.householdId };
}

/**
 * Builds a WHERE clause that matches rows owned by EITHER the user's
 * household OR (for legacy/solo rows) the user themselves.
 *
 *   household scope: WHERE (household_id = ? OR (household_id IS NULL AND user_id = ?))
 *   solo:           WHERE user_id = ?
 *
 * Use this for ANY query against the shared-resource tables (budgets,
 * goals, debts, savings_goal_contributions). Mutations should use the
 * same clause so a member editing a shared row is allowed even though
 * `user_id` doesn't match.
 */
export function sharedResourceWhere(
  householdId: string | null,
  userId:      string,
): { sql: string; binds: string[] } {
  if (householdId) {
    return {
      sql:   "(household_id = ? OR (household_id IS NULL AND user_id = ?))",
      binds: [householdId, userId],
    };
  }
  return { sql: "user_id = ?", binds: [userId] };
}

/** All members of the user's household including themselves (for combined queries). */
export async function getHouseholdUserIds(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const profile = await env.DB_CORE
    .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ household_id: string | null }>();

  // Not in any household → only the user themselves.
  if (!profile?.household_id) return [userId];

  // Owners + members both have profiles.household_id set, so one
  // filter is sufficient.
  const members = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE household_id = ? LIMIT 20")
    .bind(profile.household_id)
    .all<{ id: string }>();

  return (members.results ?? []).map((r) => r.id);
}
