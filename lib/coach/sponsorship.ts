/**
 * Coach-sponsored client seats (2026-06-12 repricing).
 *
 * A sponsored seat covers a connected client's consumer subscription: while
 * the sponsorship row is 'active' and the coach's subscription is live, the
 * client passes the /app/* gate without their own `subscriptions` row (third
 * coverage source in gateForApp, alongside the coach bundle and the
 * household bundle).
 *
 * Seat economics (lib/coach/plans.ts):
 *   - Each plan INCLUDES `includedSponsoredSeats` (10/30/50) in the base
 *     price — sponsoring within the allotment never touches Stripe.
 *   - Seats beyond the allotment bill at COACH_SEAT_OVERAGE_USD/seat/mo as a
 *     quantity on the STRIPE_COACH_SEAT_PRICE_ID price attached to the
 *     coach's Stripe subscription (`syncSeatOverage`). Overage therefore
 *     requires a real Stripe subscription — a locally-provisioned trial
 *     coach sub can sponsor only up to the included allotment.
 *
 * Lifecycle: active → revoked (coach choice) | lapsed (coach sub ended).
 * Either exit stamps `ended_at`; the client keeps coverage for a
 * SPONSORSHIP_GRACE_DAYS grace window so a billing hiccup never instantly
 * locks a family out of their budget. Rows are never deleted.
 *
 * Every status change MUST bust the client's gate cache
 * (`invalidateGateCache`) — the middleware caches gate inputs for 5 min.
 *
 * Behavioral contract: specs/subscriptions-and-billing.md §Sponsored seats.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { COACH_PLAN_BY_KEY, COACH_SEAT_OVERAGE_USD, coachSeatPriceId } from "@/lib/coach/plans";
import type { CoachSubscriptionPlan } from "@/lib/types/db";
import { invalidateGateCache } from "@/lib/subscription";
import { sponsorshipCovers, SPONSORSHIP_GRACE_DAYS } from "@/schemas/domain/subscription";

export { sponsorshipCovers, SPONSORSHIP_GRACE_DAYS };
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.sponsorship" });

export type SponsorErrorCode =
  | "no_active_coach_subscription"
  | "not_connected_client"
  | "already_sponsored"
  | "client_self_subscribed"
  | "seat_billing_unavailable"
  | "seat_payment_failed"
  | "not_sponsored";

export interface SeatUsage {
  plan:            CoachSubscriptionPlan | null;
  includedSeats:   number;
  activeSeats:     number;
  /** Seats currently billing beyond the included allotment. */
  overageSeats:    number;
  overageUnitUsd:  number;
  /** False when the next sponsor call would need overage billing that isn't available. */
  canSponsorMore:  boolean;
}

interface CoachSubRow {
  plan:                   CoachSubscriptionPlan;
  status:                 string;
  trial_ends_at:          string | null;
  stripe_subscription_id: string | null;
}

async function getCoachSub(coachId: string): Promise<CoachSubRow | null> {
  const env = await getEnvAsync();
  return env.DB_CORE
    .prepare(
      "SELECT plan, status, trial_ends_at, stripe_subscription_id " +
      "FROM coach_subscriptions WHERE coach_id = ? LIMIT 1",
    )
    .bind(coachId)
    .first<CoachSubRow>();
}

function coachSubLive(sub: CoachSubRow | null): boolean {
  if (!sub) return false;
  if (sub.status === "active") return true;
  if (sub.status !== "trialing") return false;
  return !sub.trial_ends_at || new Date(sub.trial_ends_at).getTime() > Date.now();
}

async function countActiveSeats(coachId: string): Promise<number> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM sponsored_seats WHERE coach_id = ? AND status = 'active'")
    .bind(coachId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Seat usage for the coach billing/settings + invite surfaces. */
export async function getSeatUsage(coachId: string): Promise<SeatUsage> {
  const env = await getEnvAsync();
  const [sub, activeSeats] = await Promise.all([getCoachSub(coachId), countActiveSeats(coachId)]);
  const includedSeats = sub ? COACH_PLAN_BY_KEY[sub.plan].includedSponsoredSeats : 0;
  const overageSeats  = Math.max(0, activeSeats - includedSeats);
  const nextNeedsOverage = activeSeats + 1 > includedSeats;
  const overageAvailable = !!coachSeatPriceId(env) && !!sub?.stripe_subscription_id;
  return {
    plan:           sub?.plan ?? null,
    includedSeats,
    activeSeats,
    overageSeats,
    overageUnitUsd: COACH_SEAT_OVERAGE_USD,
    canSponsorMore: coachSubLive(sub) && (!nextNeedsOverage || overageAvailable),
  };
}

/** Force a seat-price quantity item back to `qty` with no proration — used
 *  to undo a quantity bump after an immediate-charge payment failure so
 *  Stripe matches the seat the caller is about to roll back. */
async function revertSeatQuantity(
  stripe:    ReturnType<typeof getStripe>,
  subId:     string,
  seatPrice: string,
  qty:       number,
): Promise<void> {
  const s = await stripe.subscriptions.retrieve(subId);
  const item = s.items.data.find((i) => i.price?.id === seatPrice);
  if (!item) {
    if (qty > 0) {
      await stripe.subscriptionItems.create({
        subscription: subId, price: seatPrice, quantity: qty, proration_behavior: "none",
      });
    }
    return;
  }
  if (qty <= 0) {
    await stripe.subscriptionItems.del(item.id, { proration_behavior: "none" });
  } else if (item.quantity !== qty) {
    await stripe.subscriptionItems.update(item.id, { quantity: qty, proration_behavior: "none" });
  }
}

/**
 * Reconcile the Stripe seat-overage quantity with the active seat count.
 * No-ops when the coach has no Stripe subscription (local trial) — callers
 * must have already blocked overage sponsorship in that state.
 *
 * `chargeNow` (sponsor-driven increase only): invoice the prorated charge
 * immediately and REQUIRE payment. A declined card throws after reverting
 * the quantity, so the caller rolls back the seat — a seat is never granted
 * unpaid. Background/revoke callers omit it: increases ride the next invoice
 * (`create_prorations`), decreases credit the next invoice.
 */
export async function syncSeatOverage(
  coachId: string,
  opts: { chargeNow?: boolean } = {},
): Promise<void> {
  const sub = await getCoachSub(coachId);
  if (!sub?.stripe_subscription_id) return;
  const env = await getEnvAsync();
  const seatPrice = coachSeatPriceId(env);
  if (!seatPrice) return;

  const activeSeats   = await countActiveSeats(coachId);
  const includedSeats = COACH_PLAN_BY_KEY[sub.plan].includedSponsoredSeats;
  const overage       = Math.max(0, activeSeats - includedSeats);

  const stripe = getStripe();
  const stripeSub = await stripe.subscriptions.retrieve(sub.stripe_subscription_id);
  const seatItem = stripeSub.items.data.find((i) => i.price?.id === seatPrice);
  const prevQty  = seatItem?.quantity ?? 0;

  if (overage === 0) {
    // Dropping back within the included allotment — credit the unused
    // portion to the next invoice rather than cutting a same-day refund.
    if (seatItem) await stripe.subscriptionItems.del(seatItem.id, { proration_behavior: "create_prorations" });
    log.info("seat_overage_synced", { coachId, activeSeats, includedSeats, overage });
    return;
  }

  if (overage === prevQty) {
    log.info("seat_overage_synced", { coachId, activeSeats, includedSeats, overage, noop: true });
    return;
  }

  const increasing = overage > prevQty;

  // Apply the quantity change with create_prorations so the proration is
  // queued as a pending invoice item we can invoice (and confirm payment on)
  // ourselves below. A decrease just credits the next invoice.
  if (seatItem) {
    await stripe.subscriptionItems.update(seatItem.id, { quantity: overage, proration_behavior: "create_prorations" });
  } else {
    await stripe.subscriptionItems.create({
      subscription: sub.stripe_subscription_id, price: seatPrice, quantity: overage, proration_behavior: "create_prorations",
    });
  }

  // Immediate, payment-verified charge for a sponsor-driven increase.
  if (opts.chargeNow && increasing) {
    const customerId = typeof stripeSub.customer === "string" ? stripeSub.customer : stripeSub.customer.id;
    let invoiceId: string | undefined;
    try {
      // Invoicing a subscription pulls in that subscription's pending
      // proration items by default — do NOT also pass
      // pending_invoice_items_behavior (Stripe rejects the combination).
      const invoice = await stripe.invoices.create({
        customer: customerId,
        subscription: sub.stripe_subscription_id,
        auto_advance: false,
      });
      invoiceId = invoice.id;
      const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
      log.info("seat_overage_invoice", { coachId, invoiceId, amountDue: finalized.amount_due });
      if ((finalized.amount_due ?? 0) > 0) {
        await stripe.invoices.pay(finalized.id); // throws StripeCardError on a declined card
      }
    } catch (payErr) {
      // Couldn't confirm payment — void the unpaid invoice (keep it out of
      // dunning), revert the quantity so Stripe matches the seat we're about
      // to roll back, then rethrow so sponsorClient fails the sponsor.
      if (invoiceId) {
        await stripe.invoices.voidInvoice(invoiceId).catch((e) =>
          log.error("seat_overage_void_failed", { coachId, invoiceId, err: e }));
      }
      await revertSeatQuantity(stripe, sub.stripe_subscription_id, seatPrice, prevQty).catch((e) =>
        log.error("seat_overage_revert_failed", { coachId, err: e }));
      throw payErr;
    }
  }

  log.info("seat_overage_synced", { coachId, activeSeats, includedSeats, overage });
}

export type SponsorResult =
  | { ok: true; usage: SeatUsage }
  | { ok: false; code: SponsorErrorCode };

/**
 * Sponsor a connected client. Validates: live coach sub, an active
 * coach_connections row for this pair, no existing active sponsorship for
 * the client (any coach), and — when the seat would exceed the included
 * allotment — that overage billing is configured.
 *
 * A client who already self-pays CAN be sponsored (sponsorship simply makes
 * their own renewal unnecessary; we surface that in the UI rather than
 * blocking — the client cancels their own sub from settings).
 */
export async function sponsorClient(coachId: string, clientUserId: string): Promise<SponsorResult> {
  const env = await getEnvAsync();
  const sub = await getCoachSub(coachId);
  if (!coachSubLive(sub)) return { ok: false, code: "no_active_coach_subscription" };

  const connection = await env.DB_CORE
    .prepare(
      "SELECT id FROM coach_connections WHERE coach_id = ? AND customer_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(coachId, clientUserId)
    .first<{ id: string }>();
  if (!connection) return { ok: false, code: "not_connected_client" };

  const existing = await env.DB_CORE
    .prepare("SELECT id FROM sponsored_seats WHERE client_user_id = ? AND status = 'active' LIMIT 1")
    .bind(clientUserId)
    .first<{ id: string }>();
  if (existing) return { ok: false, code: "already_sponsored" };

  const activeSeats   = await countActiveSeats(coachId);
  const includedSeats = COACH_PLAN_BY_KEY[sub!.plan].includedSponsoredSeats;
  const needsOverage  = activeSeats + 1 > includedSeats;
  if (needsOverage && (!coachSeatPriceId(env) || !sub!.stripe_subscription_id)) {
    return { ok: false, code: "seat_billing_unavailable" };
  }

  const id = crypto.randomUUID();
  try {
    await env.DB_CORE
      .prepare(
        "INSERT INTO sponsored_seats (id, coach_id, client_user_id, status) VALUES (?, ?, ?, 'active')",
      )
      .bind(id, coachId, clientUserId)
      .run();
  } catch (err) {
    // Partial-unique race: someone else sponsored this client between the
    // SELECT and the INSERT.
    const msg = err instanceof Error ? err.message : String(err);
    if (/unique|constraint/i.test(msg)) return { ok: false, code: "already_sponsored" };
    throw err;
  }

  if (needsOverage) {
    try {
      // chargeNow: bill + confirm payment synchronously. A declined card
      // throws (after syncSeatOverage reverts the Stripe quantity).
      await syncSeatOverage(coachId, { chargeNow: true });
    } catch (err) {
      // Couldn't bill the seat — roll it back so we never cover a client we
      // can't charge for. A card decline gets its own code/copy; anything
      // else is surfaced as billing-unavailable.
      const isCardDecline = (err as { type?: string }).type === "StripeCardError";
      log.error("seat_overage_sync_failed_rollback", { coachId, clientUserId, isCardDecline, err });
      await env.DB_CORE
        .prepare("DELETE FROM sponsored_seats WHERE id = ?")
        .bind(id)
        .run();
      return { ok: false, code: isCardDecline ? "seat_payment_failed" : "seat_billing_unavailable" };
    }
  }

  await invalidateGateCache(env.KV_CACHE, clientUserId);
  await auditAction({
    userId: coachId,
    action: "coach.seat_sponsored",
    resourceType: "sponsored_seat",
    resourceId: id,
    metadata: { clientUserId },
  }).catch(() => {});
  track(env, "coach_seat_sponsored", { userId: clientUserId, coachId, planTier: sub!.plan });

  return { ok: true, usage: await getSeatUsage(coachId) };
}

/** Whether this coach actively sponsors this client (client-card toggle state). */
export async function isSponsoredByCoach(coachId: string, clientUserId: string): Promise<boolean> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      "SELECT 1 AS x FROM sponsored_seats WHERE coach_id = ? AND client_user_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(coachId, clientUserId)
    .first<{ x: number }>();
  return !!row;
}

/** Revoke a coach's own sponsorship of a client (14-day client grace). */
export async function revokeSponsorship(coachId: string, clientUserId: string): Promise<SponsorResult> {
  const env = await getEnvAsync();
  const result = await env.DB_CORE
    .prepare(
      `UPDATE sponsored_seats
          SET status = 'revoked',
              ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE coach_id = ? AND client_user_id = ? AND status = 'active'`,
    )
    .bind(coachId, clientUserId)
    .run();
  if ((result.meta?.changes ?? 0) === 0) return { ok: false, code: "not_sponsored" };

  // Stripe sync is best-effort on revoke — failing to shrink the quantity
  // costs the COACH money (never the client), and the next sponsor/revoke
  // or webhook-driven sync reconciles it.
  await syncSeatOverage(coachId).catch((err) =>
    log.error("seat_overage_sync_failed_on_revoke", { coachId, err }),
  );

  await invalidateGateCache(env.KV_CACHE, clientUserId);
  await auditAction({
    userId: coachId,
    action: "coach.seat_revoked",
    resourceType: "sponsored_seat",
    resourceId: clientUserId,
    metadata: { clientUserId },
  }).catch(() => {});
  track(env, "coach_seat_revoked", { userId: clientUserId, coachId });

  return { ok: true, usage: await getSeatUsage(coachId) };
}

/**
 * Lapse every active sponsorship for a coach — called from the Stripe
 * webhook when the coach subscription is deleted/cancelled. Clients get the
 * standard grace window from `ended_at`. No Stripe sync (the subscription
 * is gone).
 */
export async function lapseSponsorshipsForCoach(coachId: string): Promise<number> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare("SELECT client_user_id FROM sponsored_seats WHERE coach_id = ? AND status = 'active'")
    .bind(coachId)
    .all<{ client_user_id: string }>();
  if (!results?.length) return 0;

  await env.DB_CORE
    .prepare(
      `UPDATE sponsored_seats
          SET status = 'lapsed',
              ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE coach_id = ? AND status = 'active'`,
    )
    .bind(coachId)
    .run();

  await Promise.all(results.map((r) => invalidateGateCache(env.KV_CACHE, r.client_user_id)));
  await auditAction({
    userId: coachId,
    action: "coach.seats_lapsed",
    resourceType: "sponsored_seat",
    resourceId: coachId,
    metadata: { count: results.length },
  }).catch(() => {});
  track(env, "coach_seats_lapsed", { coachId, value: results.length });
  log.info("sponsorships_lapsed", { coachId, count: results.length });
  return results.length;
}

/**
 * Bust the gate caches of every actively-sponsored client of a coach. Call
 * after any coach_subscriptions status change (webhook upsert) — a coach sub
 * going past_due/active flips their clients' coverage too.
 */
export async function invalidateSponsoredClientGates(coachId: string): Promise<void> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare("SELECT client_user_id FROM sponsored_seats WHERE coach_id = ? AND status = 'active' LIMIT 500")
    .bind(coachId)
    .all<{ client_user_id: string }>()
    .catch(() => ({ results: [] as { client_user_id: string }[] }));
  await Promise.all((results ?? []).map((r) => invalidateGateCache(env.KV_CACHE, r.client_user_id)));
}

export interface ClientSponsorshipState {
  status:     "active" | "revoked" | "lapsed";
  coachId:    string;
  coachName:  string | null;
  endedAt:    string | null;
  /** True while the row (active, or ended within grace) covers the client. */
  covering:   boolean;
}

/**
 * The client-side view: who (if anyone) sponsors this user. Used by the
 * billing settings page + mobile billing screen + sponsorship-ended page.
 */
export async function getSponsorshipForClient(clientUserId: string): Promise<ClientSponsorshipState | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT ss.status, ss.coach_id, ss.ended_at,
              cp.display_name AS coach_name,
              cs.status AS coach_status, cs.trial_ends_at AS coach_trial
         FROM sponsored_seats ss
         LEFT JOIN coach_profiles cp ON cp.id = ss.coach_id
         LEFT JOIN coach_subscriptions cs ON cs.coach_id = ss.coach_id
        WHERE ss.client_user_id = ?
        ORDER BY ss.started_at DESC
        LIMIT 1`,
    )
    .bind(clientUserId)
    .first<{
      status: "active" | "revoked" | "lapsed";
      coach_id: string;
      ended_at: string | null;
      coach_name: string | null;
      coach_status: string | null;
      coach_trial: string | null;
    }>();
  if (!row) return null;

  return {
    status:    row.status,
    coachId:   row.coach_id,
    coachName: row.coach_name,
    endedAt:   row.ended_at,
    covering:  sponsorshipCovers({ status: row.status, ended_at: row.ended_at }),
  };
}
