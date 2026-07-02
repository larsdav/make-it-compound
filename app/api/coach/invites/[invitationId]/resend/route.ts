/**
 * POST /api/coach/invites/[invitationId]/resend
 *
 * REST mirror of the web resendCoachInvite Server Action
 * (app/(coach)/coach/invite/actions.ts) — same gating (approved coach
 * profile), same lib/coach/invitations.resendInvitation primitive (refreshes
 * the token + expiry), same invitation email, same audit trail. Mobile's
 * pending-invitations list posts here.
 *
 * Stable error code the mobile client branches on: invite_email_failed.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, notFound, apiError, serverError, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { resendInvitation } from "@/lib/coach/invitations";
import { sendClientInvitationEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";
import { COACH_ERRORS } from "@/lib/errors/messages";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.invites.resend" });

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ invitationId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`coach-invite-resend:${user.id}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT display_name, application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ display_name: string; application_status: string }>();
  if (!profile || profile.application_status !== "approved") return forbidden();

  const { invitationId } = await ctx.params;

  const refreshed = await resendInvitation(user.id, invitationId);
  if (!refreshed.ok || !refreshed.token) {
    if (refreshed.reason === "not_found") return notFound("Invitation not found");
    log.error("resend_failed", { userId: user.id, reason: refreshed.reason });
    return serverError(COACH_ERRORS.inviteCreateFailed);
  }

  // Defense-in-depth: scope the re-read to the calling coach. resendInvitation()
  // already verified ownership, but this lookup must never be able to return
  // (and email) another coach's invitation — an unscoped SELECT here would
  // leak their client's email address. Missing row → same 404 as above
  // (anti-enumeration).
  const invitation = await env.DB_SESSIONS
    .prepare("SELECT invited_email, personal_message FROM client_invitations WHERE id = ? AND coach_id = ? LIMIT 1")
    .bind(invitationId, user.id)
    .first<{ invited_email: string; personal_message: string | null }>();
  if (!invitation?.invited_email) return notFound("Invitation not found");

  const inviteUrl = `${SITE_URL}/signup?invite=${refreshed.token}`;
  let emailError: string | null = null;
  try {
    await sendClientInvitationEmail({
      toEmail:         invitation.invited_email,
      coachName:       profile.display_name,
      inviteUrl,
      personalMessage: invitation.personal_message ?? null,
    });
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
    log.error("resend_email_failed", { userId: user.id, err: emailError });
  }

  void auditAction({
    userId:       user.id,
    action:       "coach.invitation_resent",
    resourceType: "coach_invitation",
    resourceId:   invitationId,
    success:      emailError === null,
    metadata:     { surface: "api", email_error: emailError ?? undefined },
  });

  if (emailError) return apiError(502, COACH_ERRORS.inviteEmailFailed, { code: "invite_email_failed" });
  return NextResponse.json({ ok: true });
}
