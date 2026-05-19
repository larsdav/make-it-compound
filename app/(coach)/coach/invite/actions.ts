"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { createCoachInvitation, resendInvitation } from "@/lib/coach/invitations";
import { sendClientInvitationEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";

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
  void sendClientInvitationEmail({
    toEmail:         parsed.data.email,
    coachName:       coach.displayName,
    inviteUrl,
    personalMessage: parsed.data.personalMessage?.trim() || null,
  }).catch((e) => console.error("[coach/invite] email failed:", e instanceof Error ? e.message : e));

  void auditAction({
    userId:       coach.userId,
    action:       "coach.invitation_sent",
    resourceType: "coach_invitation",
    resourceId:   result.invitationId,
    success:      true,
    metadata:     { invited_email: parsed.data.email },
  });

  revalidatePath("/coach/invite");
  revalidatePath("/coach");
  return { ok: true };
}

export async function resendCoachInvite(formData: FormData): Promise<void> {
  const coach = await assertCoach();
  const invitationId = String(formData.get("invitationId") ?? "");
  if (!invitationId) throw new Error("Missing invitationId");

  const refreshed = await resendInvitation(coach.userId, invitationId);
  if (!refreshed.ok || !refreshed.token) throw new Error(refreshed.reason ?? "resend_failed");

  const env = await getEnvAsync();
  const invitation = await env.DB_SESSIONS
    .prepare(
      "SELECT invited_email, personal_message FROM client_invitations WHERE id = ? LIMIT 1",
    )
    .bind(invitationId)
    .first<{ invited_email: string; personal_message: string | null }>();

  const inviteUrl = `${SITE_URL}/signup?invite=${refreshed.token}`;
  if (invitation?.invited_email) {
    void sendClientInvitationEmail({
      toEmail:         invitation.invited_email,
      coachName:       coach.displayName,
      inviteUrl,
      personalMessage: invitation.personal_message ?? null,
    }).catch((e) => console.error("[coach/invite] resend email failed:", e instanceof Error ? e.message : e));
  }

  void auditAction({
    userId:       coach.userId,
    action:       "coach.invitation_resent",
    resourceType: "coach_invitation",
    resourceId:   invitationId,
    success:      true,
  });

  revalidatePath("/coach/invite");
}
