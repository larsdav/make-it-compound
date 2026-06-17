/**
 * POST   /api/coach/clients/[clientId]/sponsorship — sponsor this client's
 *        consumer subscription (consumes a seat against the plan allotment;
 *        overage seats bill at COACH_SEAT_OVERAGE_USD via the seat add-on).
 * DELETE /api/coach/clients/[clientId]/sponsorship — revoke the sponsorship
 *        (the client keeps app access for the 14-day grace window).
 *
 * Stable error codes (SPONSORSHIP_ERROR_CODES in lib/api/errors.ts — part of
 * the mobile contract): no_active_coach_subscription, not_connected_client,
 * already_sponsored, seat_billing_unavailable, seat_payment_failed,
 * not_sponsored.
 *
 * Coach-owned resource: sponsorship is the coach's billing relationship, so
 * this is a permitted coach-zone mutation (it never writes client data).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, serverError, apiError } from "@/lib/api-error";
import { assertCoachAccess } from "@/lib/coach/access";
import { sponsorClient, revokeSponsorship, type SponsorErrorCode } from "@/lib/coach/sponsorship";
import { logger } from "@/lib/log";
import type { SponsorshipMutationResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.sponsorship" });

const ERROR_STATUS: Record<SponsorErrorCode, number> = {
  no_active_coach_subscription: 403,
  not_connected_client:         400,
  already_sponsored:            409,
  client_self_subscribed:       409,
  seat_billing_unavailable:     409,
  seat_payment_failed:          402,
  trial_overage_blocked:        409,
  not_sponsored:                404,
};

const ERROR_COPY: Record<SponsorErrorCode, string> = {
  no_active_coach_subscription: "Your coach subscription isn't active. Pick a plan to sponsor clients.",
  not_connected_client:         "You can only sponsor clients who are actively connected to you.",
  already_sponsored:            "This client is already covered by a sponsored seat.",
  client_self_subscribed:       "This client already pays for their own subscription.",
  seat_billing_unavailable:     "You've used all the seats included in your plan, and additional-seat billing isn't available right now. Contact support or upgrade your plan.",
  seat_payment_failed:          "Your card was declined for the additional seat, so it wasn't added. Update your payment method in billing and try again.",
  trial_overage_blocked:        "Your included seats are full. You can sponsor additional seats once your trial converts to a paid plan.",
  not_sponsored:                "You don't currently sponsor this client.",
};

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const result = await sponsorClient(user.id, clientId);
    if (!result.ok) {
      return apiError(ERROR_STATUS[result.code], ERROR_COPY[result.code], { code: result.code });
    }
    const body: SponsorshipMutationResponse = { sponsored: true, usage: result.usage };
    return NextResponse.json(body);
  } catch (err) {
    log.error("sponsor_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const result = await revokeSponsorship(user.id, clientId);
    if (!result.ok) {
      return apiError(ERROR_STATUS[result.code], ERROR_COPY[result.code], { code: result.code });
    }
    const body: SponsorshipMutationResponse = { sponsored: false, usage: result.usage };
    return NextResponse.json(body);
  } catch (err) {
    log.error("revoke_sponsorship_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
