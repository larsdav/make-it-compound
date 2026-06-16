"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess } from "@/lib/coach/access";
import {
  sponsorClient,
  revokeSponsorship,
  type SponsorErrorCode,
} from "@/lib/coach/sponsorship";

type Result = { ok: true } | { ok: false; error: string; code?: SponsorErrorCode };

// User-facing copy per stable code — mirrors the REST route
// (app/api/coach/clients/[clientId]/sponsorship/route.ts).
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

const InputSchema = z.object({ customerId: z.string().uuid("Invalid client id") });

async function authedCoach(customerId: string): Promise<{ ok: true; coachId: string } | Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };
  return { ok: true, coachId: user.id };
}

export async function sponsorClientAction(input: { customerId: string }): Promise<Result> {
  const parsed = InputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const auth = await authedCoach(parsed.data.customerId);
  if (!("coachId" in auth)) return auth;

  const result = await sponsorClient(auth.coachId, parsed.data.customerId);
  if (!result.ok) return { ok: false, error: ERROR_COPY[result.code], code: result.code };

  revalidatePath(`/coach/clients/${parsed.data.customerId}`);
  return { ok: true };
}

export async function revokeSponsorshipAction(input: { customerId: string }): Promise<Result> {
  const parsed = InputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const auth = await authedCoach(parsed.data.customerId);
  if (!("coachId" in auth)) return auth;

  const result = await revokeSponsorship(auth.coachId, parsed.data.customerId);
  if (!result.ok) return { ok: false, error: ERROR_COPY[result.code], code: result.code };

  revalidatePath(`/coach/clients/${parsed.data.customerId}`);
  return { ok: true };
}
