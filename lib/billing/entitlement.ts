/**
 * Authoritative "can this user reach /app/*?" check, server-side.
 *
 * Mirrors exactly what the middleware assembles before calling `gateForApp`
 * (middleware.ts: own consumer sub + coach bundle + household-owner bundle +
 * coach-sponsored seat). Kept here so background jobs — chiefly the
 * entitlement reaper (lib/billing/entitlement-reaper.ts) — decide revocation
 * with the SAME logic the gate uses, never a divergent re-implementation.
 *
 * This intentionally re-reads the gate inputs from D1 rather than the 60s KV
 * gate cache: a daily cron has no warm cache and must see ground truth.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { gateForApp, sponsorshipCovers } from "@/schemas/domain/subscription";

type SubStatus = "trialing" | "active" | "past_due" | "cancelled" | "paused";

export interface OwnSubRow {
  status:                  SubStatus;
  trial_ends_at:           string | null;
  current_period_ends_at:  string | null;
  entitlement_lost_at:     string | null;
}

/**
 * True when the user would currently pass the /app/* gate via ANY coverage
 * source. The reaper calls this AFTER its cheap own-sub pre-filter to avoid
 * revoking a user still covered by a coach/household/sponsored-seat bundle.
 */
export async function isEntitledToApp(
  env: { DB_CORE: D1Database },
  userId: string,
  ownSub?: OwnSubRow | null,
  now: Date = new Date(),
): Promise<boolean> {
  // 1. Own consumer subscription (caller may pass it to avoid a re-read).
  const sub =
    ownSub !== undefined
      ? ownSub
      : await env.DB_CORE
          .prepare(
            "SELECT status, trial_ends_at, current_period_ends_at FROM subscriptions WHERE user_id = ? LIMIT 1",
          )
          .bind(userId)
          .first<OwnSubRow>();

  // 2. Coach bundle — a coach paying for the practice platform gets the app.
  const coachSub = await env.DB_CORE
    .prepare("SELECT status, trial_ends_at FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(userId)
    .first<{ status: SubStatus; trial_ends_at: string | null }>()
    .catch(() => null);

  // 3. Household-owner bundle — only when this user is a NON-owner member of a
  //    household (mirrors middleware.ts: the member rides on the owner's sub).
  let householdOwnerSub: { status: SubStatus; trial_ends_at: string | null } | null = null;
  let isHouseholdMember = false;
  const prof = await env.DB_CORE
    .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ household_id: string | null }>()
    .catch(() => null);
  if (prof?.household_id) {
    const ownerRow = await env.DB_CORE
      .prepare(
        `SELECT s.status AS owner_status, s.trial_ends_at AS owner_trial
         FROM households h
         JOIN subscriptions s ON s.user_id = h.owner_id
         WHERE h.id = ? AND h.owner_id != ? LIMIT 1`,
      )
      .bind(prof.household_id, userId)
      .first<{ owner_status: SubStatus | null; owner_trial: string | null }>()
      .catch(() => null);
    if (ownerRow) {
      isHouseholdMember = true;
      householdOwnerSub = ownerRow.owner_status
        ? { status: ownerRow.owner_status, trial_ends_at: ownerRow.owner_trial }
        : null;
    }
  }

  // 4. Coach-sponsored seat (sponsored_seats, migration 0100). Most-recent row
  //    for this client; sponsorshipCovers handles active + 14-day grace.
  let sponsorCovered = false;
  const seat = await env.DB_CORE
    .prepare(
      "SELECT status, ended_at FROM sponsored_seats WHERE client_user_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .bind(userId)
    .first<{ status: string; ended_at: string | null }>()
    .catch(() => null);
  if (seat) sponsorCovered = sponsorshipCovers(seat, now);

  return gateForApp(sub, {
    coachSubscription: coachSub,
    householdOwnerSubscription: householdOwnerSub,
    isHouseholdMember,
    sponsorCovered,
    now,
  }).allow;
}

/**
 * When did this user's OWN subscription stop granting app access?
 *
 *   • cancelled / past_due / paused → the set-once webhook stamp
 *     (`entitlement_lost_at`, migration 0103).
 *   • trialing past trial_ends_at   → trial_ends_at (bootstrapped D1 trials
 *     never hit a webhook, so the stamp is NULL; trial_ends_at is exact).
 *
 * Returns null when the row still grants access (active/non-expired trial) or
 * when we genuinely can't date the loss — the reaper skips null rather than
 * guessing a revocation time.
 */
export function entitlementLostAt(row: OwnSubRow, now: Date = new Date()): string | null {
  if (row.entitlement_lost_at) return row.entitlement_lost_at;
  if (
    row.status === "trialing" &&
    row.trial_ends_at &&
    new Date(row.trial_ends_at).getTime() < now.getTime()
  ) {
    return row.trial_ends_at;
  }
  return null;
}
