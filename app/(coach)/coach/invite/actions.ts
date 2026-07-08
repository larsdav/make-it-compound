"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { createCoachInvitation, resendInvitation } from "@/lib/coach/invitations";
import { BULK_INVITE_MAX } from "@/lib/coach/invite-constants";
import { sendClientInvitationEmail } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";
import { COACH_ERRORS, HOUSEHOLD_ERRORS } from "@/lib/errors/messages";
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
    if (result.reason === "household_partner_of_client") {
      return {
        ok: false,
        error: result.existingClientName
          ? `This person is already connected to your client ${result.existingClientName}'s household. They have access to the shared budget through that relationship.`
          : HOUSEHOLD_ERRORS.partnerOfClient,
        reason: result.reason,
      };
    }
    return { ok: false, error: COACH_ERRORS.inviteCreateFailed };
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
    return { ok: false, error: COACH_ERRORS.inviteEmailFailed, reason: "email_failed" };
  }
  return { ok: true };
}

const BulkInviteSchema = z.object({
  emails:          z.array(z.string().email().max(254)).min(1).max(BULK_INVITE_MAX),
  personalMessage: z.string().trim().max(2000).optional(),
});

export interface BulkInviteResult {
  ok: boolean;
  error?: string;
  sent: number;
  failed: number;
  results: Array<{ email: string; ok: boolean; error?: string }>;
}

/**
 * Bulk client invitation — paste/CSV path for a coach migrating an existing
 * book. Reuses the single-invite primitives so limit enforcement, token
 * hashing, and the invitation email are identical to the one-at-a-time flow.
 *
 * Emails are de-duplicated and processed sequentially so the per-client
 * `enforceClientLimit` check fails closed the moment slots run out — the
 * remaining recipients come back as failures with a clear reason rather than
 * silently over-filling the plan.
 */
export async function sendBulkCoachInvites(input: {
  emails: string[];
  personalMessage?: string;
}): Promise<BulkInviteResult> {
  const coach = await assertCoach().catch(() => null);
  if (!coach) return { ok: false, error: "Unauthorized", sent: 0, failed: 0, results: [] };

  // Normalise + de-dupe before validation so the cap counts unique addresses.
  const unique = Array.from(
    new Set(input.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
  );
  const parsed = BulkInviteSchema.safeParse({ emails: unique, personalMessage: input.personalMessage });
  if (!parsed.success) {
    const tooMany = unique.length > BULK_INVITE_MAX;
    return {
      ok: false,
      error: tooMany
        ? `Too many addresses — send at most ${BULK_INVITE_MAX} at a time.`
        : "No valid email addresses found. Check the formatting and try again.",
      sent: 0,
      failed: 0,
      results: [],
    };
  }

  const message = parsed.data.personalMessage?.trim() || null;
  const results: BulkInviteResult["results"] = [];

  for (const email of parsed.data.emails) {
    const created = await createCoachInvitation(coach.userId, email, message);
    if (!created.ok) {
      const error =
        created.reason === "client_limit_reached"
          ? `Plan limit reached (${created.limit ?? 0} clients)`
          : created.reason === "no_active_coach_subscription"
            ? "Choose a plan first"
            : created.reason === "household_partner_of_client"
              ? "Already covered by an existing client's household"
              : "Could not create invitation";
      results.push({ email, ok: false, error });
      // Once we hit the plan ceiling every subsequent invite will fail the
      // same way — stop early and report the rest as skipped.
      if (created.reason === "client_limit_reached") {
        for (const rest of parsed.data.emails.slice(parsed.data.emails.indexOf(email) + 1)) {
          results.push({ email: rest, ok: false, error: "Skipped — plan limit reached" });
        }
        break;
      }
      continue;
    }

    const inviteUrl = `${SITE_URL}/signup?invite=${created.token}`;
    let emailError: string | null = null;
    try {
      await sendClientInvitationEmail({
        toEmail:         email,
        coachName:       coach.displayName,
        inviteUrl,
        personalMessage: message,
      });
    } catch (e) {
      emailError = e instanceof Error ? e.message : String(e);
      log.error("bulk_invite_email_failed", { err: emailError });
    }

    void auditAction({
      userId:       coach.userId,
      action:       "coach.invitation_sent",
      resourceType: "coach_invitation",
      resourceId:   created.invitationId,
      success:      emailError === null,
      metadata:     { invited_email: email, bulk: true, email_error: emailError ?? undefined },
    });

    results.push(
      emailError
        ? { email, ok: false, error: "Created, but email failed to send" }
        : { email, ok: true },
    );
  }

  const sent = results.filter((r) => r.ok).length;
  const failed = results.length - sent;

  revalidatePath("/coach/invite");
  revalidatePath("/coach");

  return { ok: sent > 0, sent, failed, results };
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
  // Defense-in-depth (API-1): re-scope the re-read to the calling coach even
  // though resendInvitation() already verified ownership — an unscoped SELECT
  // here would be able to return (and email) another coach's invited address.
  // Mirrors the REST twin POST /api/coach/invites/[invitationId]/resend.
  const invitation = await env.DB_SESSIONS
    .prepare(
      "SELECT invited_email, personal_message FROM client_invitations WHERE id = ? AND coach_id = ? LIMIT 1",
    )
    .bind(invitationId, coach.userId)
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
  if (emailError) return { ok: false, error: COACH_ERRORS.inviteEmailFailed, reason: "email_failed" };
  return { ok: true };
}
