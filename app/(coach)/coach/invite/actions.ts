"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { createCoachInvitation, resendInvitation } from "@/lib/coach/invitations";
import { sendClientInvitationEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.invite.actions" });

const InviteSchema = z.object({
  email:           z.string().email().max(254),
  personalMessage: z.string().trim().max(2000).optional(),
});

async function assertCoach(): Promise<{ userId: string; displayName: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT display_name, application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ display_name: string; application_status: string }>();
  if (!profile || profile.application_status !== "approved") throw new Error("Unauthorized");
  return { userId: user.id, displayName: profile.display_name };
}

export type InviteResult =
  | { ok: true }
  | { ok: false; error: string; reason?: string };

export async function sendCoachInvite(formData: FormData): Promise<InviteResult> {
  const coach = await assertCoach().catch(() => null);
  if (!coach) return { ok: false, error: "Unauthorized" };

  const parsed = InviteSchema.safeParse({
    email:           formData.get("email"),
    personalMessage: formData.get("personalMessage"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const result = await createCoachInvitation(
    coach.userId,
    parsed.data.email,
    parsed.data.personalMessage?.trim() || null,
  );
  if (!result.ok) {
    if (result.reason === "client_limit_reached") {
      return {
        ok: false,
        error: `You've used all ${result.limit ?? 0} of your client slots. Upgrade your plan to invite more.`,
        reason: result.reason,
      };
    }
    if (result.reason === "no_active_coach_subscription") {
      return { ok: false, error: "Choose a plan first to invite clients.", reason: result.reason };
    }
    return { ok: false, error: "Could not create invitation." };
  }

  const inviteUrl = `${SITE_URL}/signup?invite=${result.token}`;

  // Await the send so a Resend error surfaces to the UI instead of being
  // logged + lost (previously this was fire-and-forget, which made "sent"
  // mean "queued the promise" rather than "Resend accepted the message").
  let emailError: string | null = null;
  try {
    await sendClientInvitationEmail({
      toEmail:         parsed.data.email,
      coachName:       coach.displayName,
      inviteUrl,
      personalMessage: parsed.data.personalMessage?.trim() || null,
    });
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
    log.error("invite_email_failed", { err: emailError });
  }

  void auditAction({
    userId:       coach.userId,
    action:       "coach.invitation_sent",
    resourceType: "coach_invitation",
    resourceId:   result.invitationId,
    success:      emailError === null,
    metadata:     { invited_email: parsed.data.email, email_error: emailError ?? undefined },
  });

  revalidatePath("/coach/invite");
  revalidatePath("/coach");

  // The invitation row is created either way — the recipient can still
  // sign up via the link if someone shares it manually. But surface the
  // email failure so the coach knows to send the URL themselves.
  if (emailError) {
    return { ok: false, error: `Invitation created but email failed: ${emailError}`, reason: "email_failed" };
  }
  return { ok: true };
}

export async function resendCoachInvite(formData: FormData): Promise<InviteResult> {
  const coach = await assertCoach().catch(() => null);
  if (!coach) return { ok: false, error: "Unauthorized" };

  const invitationId = String(formData.get("invitationId") ?? "");
  if (!invitationId) return { ok: false, error: "Missing invitation id" };

  const refreshed = await resendInvitation(coach.userId, invitationId);
  if (!refreshed.ok || !refreshed.token) {
    return { ok: false, error: refreshed.reason ?? "Could not refresh invitation token", reason: refreshed.reason };
  }

  const env = await getEnvAsync();
  const invitation = await env.DB_SESSIONS
    .prepare(
      "SELECT invited_email, personal_message FROM client_invitations WHERE id = ? LIMIT 1",
    )
    .bind(invitationId)
    .first<{ invited_email: string; personal_message: string | null }>();

  if (!invitation?.invited_email) {
    return { ok: false, error: "Invitation not found" };
  }

  const inviteUrl = `${SITE_URL}/signup?invite=${refreshed.token}`;
  let emailError: string | null = null;
  try {
    await sendClientInvitationEmail({
      toEmail:         invitation.invited_email,
      coachName:       coach.displayName,
      inviteUrl,
      personalMessage: invitation.personal_message ?? null,
    });
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
    log.error("resend_invite_email_failed", { err: emailError });
  }

  void auditAction({
    userId:       coach.userId,
    action:       "coach.invitation_resent",
    resourceType: "coach_invitation",
    resourceId:   invitationId,
    success:      emailError === null,
    metadata:     { email_error: emailError ?? undefined },
  });

  revalidatePath("/coach/invite");
  if (emailError) return { ok: false, error: `Resend failed: ${emailError}`, reason: "email_failed" };
  return { ok: true };
}
