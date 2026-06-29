/**
 * POST /api/coach/invites — { email, personalMessage? }
 *
 * REST mirror of the web sendCoachInvite Server Action
 * (app/(coach)/coach/invite/actions.ts) — same gating (approved coach
 * profile), same lib/coach/invitations primitive (plan-limit enforcement,
 * token hashing), same invitation email, same audit trail. Mobile's
 * "Invite client" FAB posts here.
 *
 * Error codes the mobile client branches on (stable):
 *   client_limit_reached | no_active_coach_subscription | invite_email_failed
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, badRequest, apiError, serverError, rateLimited } from "@/lib/api-error";
import { rateLimitKv } from "@/lib/rate-limit";
import { createCoachInvitation, listCoachInvitations } from "@/lib/coach/invitations";
import type { CoachInvitationsResponse } from "@/schemas/api/responses";
import { sendClientInvitationEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";
import { COACH_ERRORS, HOUSEHOLD_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.invites" });

const bodySchema = z.object({
  email:           z.string().email().max(254),
  personalMessage: z.string().trim().max(2000).optional(),
});

// GET — the coach's invitations (pending + recent), newest first. Mobile lists
// these so a coach can resend a pending one (web parity with the invite page).
export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  if (!profile || profile.application_status !== "approved") return forbidden();

  const rows = await listCoachInvitations(user.id);
  const body: CoachInvitationsResponse = {
    invitations: rows.map((r) => ({
      id:        r.id,
      email:     r.invited_email,
      status:    r.status,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    })),
  };
  return NextResponse.json(body);
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // KV-backed so the 10/min cap holds across edge isolates — each call sends a
  // Resend email to a caller-supplied address, so a per-isolate limiter (which
  // resets per colo) would let multi-PoP requests blow the email budget.
  const rl = await rateLimitKv(env.KV_CACHE, `coach-invite:${user.id}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const profile = await env.DB_CORE
    .prepare("SELECT display_name, application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ display_name: string; application_status: string }>();
  if (!profile || profile.application_status !== "approved") return forbidden();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { email, personalMessage } = parsed.data;

  const result = await createCoachInvitation(user.id, email, personalMessage?.trim() || null);
  if (!result.ok) {
    if (result.reason === "client_limit_reached") {
      return apiError(
        403,
        `You've used all ${result.limit ?? 0} of your client slots. Upgrade your plan to invite more.`,
        { code: "client_limit_reached" },
      );
    }
    if (result.reason === "no_active_coach_subscription") {
      return apiError(403, "Choose a plan first to invite clients.", {
        code: "no_active_coach_subscription",
      });
    }
    if (result.reason === "household_partner_of_client") {
      return apiError(
        409,
        result.existingClientName
          ? `This person is already connected to your client ${result.existingClientName}'s household. They have access to the shared budget through that relationship.`
          : HOUSEHOLD_ERRORS.partnerOfClient,
        { code: "household_partner_of_client" },
      );
    }
    log.error("create_failed", { userId: user.id, reason: result.reason });
    return serverError(COACH_ERRORS.inviteCreateFailed);
  }

  const inviteUrl = `${SITE_URL}/signup?invite=${result.token}`;
  let emailError: string | null = null;
  try {
    await sendClientInvitationEmail({
      toEmail:         email,
      coachName:       profile.display_name,
      inviteUrl,
      personalMessage: personalMessage?.trim() || null,
    });
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
    log.error("invite_email_failed", { userId: user.id, err: emailError });
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.invitation_sent",
    resourceType: "coach_invitation",
    resourceId:   result.invitationId,
    success:      emailError === null,
    metadata:     { invited_email: email, surface: "api", email_error: emailError ?? undefined },
  });

  // Invitation row exists either way — surface the email failure so the
  // coach knows to share the link manually (same contract as the web action).
  if (emailError) {
    return apiError(502, COACH_ERRORS.inviteEmailFailed, { code: "invite_email_failed" });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
