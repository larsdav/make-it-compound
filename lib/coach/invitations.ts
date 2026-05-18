/**
 * Coach → client invitation flow.
 *
 *   createCoachInvitation(coachId, email, message?)
 *     • enforces client limit
 *     • generates a cryptographically random 32-byte hex token
 *     • inserts a pending row that expires in 7 days
 *     • returns the token so the caller can build the email link
 *
 *   redeemInvitation(token, acceptingUserId)
 *     • validates token, expiry, status
 *     • inserts an active coach_connections row
 *     • flips invitation → accepted
 *
 *   listCoachInvitations(coachId)
 *     • for the /coach/clients management UI
 *
 *   resendInvitation(coachId, invitationId)
 *     • generates a fresh token, resets expiry, returns it
 */

import { randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { enforceClientLimit } from "@/lib/coach/limits";
import type { ClientInvitation, ClientInvitationStatus } from "@/supabase/types";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CreateInvitationResult {
  ok:      boolean;
  token?:  string;
  expiresAt?: string;
  invitationId?: string;
  reason?: string;
  limit?:  number;
  active?: number;
}

export async function createCoachInvitation(
  coachId: string,
  invitedEmail: string,
  personalMessage: string | null,
): Promise<CreateInvitationResult> {
  // Limit check first — fail closed before generating a token.
  const limit = await enforceClientLimit(coachId);
  if (!limit.ok) {
    return { ok: false, reason: limit.reason, limit: limit.limit, active: limit.active };
  }

  const admin = createAdminClient();
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();

  const { data, error } = await admin
    .from("client_invitations")
    .insert({
      coach_id:         coachId,
      invited_email:    invitedEmail.toLowerCase(),
      personal_message: personalMessage,
      status:           "pending",
      token,
      expires_at:       expiresAt,
    })
    .select("id")
    .single();

  if (error || !data) return { ok: false, reason: "insert_failed" };

  return { ok: true, token, expiresAt, invitationId: data.id };
}

export interface RedeemResult {
  ok:        boolean;
  coachId?:  string;
  reason?:   string;
}

/**
 * Validates the invitation token and, on success, inserts an active
 * coach_connections row between the inviting coach and the accepting user.
 *
 * Re-enforces the limit at redemption time — between invitation issuance
 * and acceptance, the coach may have hit their cap. In that case we expire
 * the invitation rather than silently dropping it; the coach can re-invite
 * after they upgrade.
 */
export async function redeemInvitation(
  token: string,
  acceptingUserId: string,
): Promise<RedeemResult> {
  if (!token || !acceptingUserId) return { ok: false, reason: "missing_input" };
  const admin = createAdminClient();

  const { data: invitation, error } = await admin
    .from("client_invitations")
    .select("id, coach_id, invited_email, status, expires_at")
    .eq("token", token)
    .maybeSingle();

  if (error || !invitation) return { ok: false, reason: "invalid_token" };
  if (invitation.status !== "pending") return { ok: false, reason: invitation.status };
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
    await admin.from("client_invitations").update({ status: "expired" }).eq("id", invitation.id);
    return { ok: false, reason: "expired" };
  }

  // The redemption MUST happen against the same email the invite was issued
  // to. We trust acceptingUserId (set by the server from auth.uid) and look
  // up its email rather than reading from the request body.
  const { data: { user } } = await admin.auth.admin.getUserById(acceptingUserId);
  if (user?.email?.toLowerCase() !== invitation.invited_email.toLowerCase()) {
    return { ok: false, reason: "email_mismatch" };
  }

  // Re-enforce limit.
  const limit = await enforceClientLimit(invitation.coach_id);
  if (!limit.ok) {
    await admin.from("client_invitations").update({ status: "expired" }).eq("id", invitation.id);
    return { ok: false, reason: "coach_at_limit" };
  }

  // Create or refresh the coach_connections row.
  const { error: connErr } = await admin
    .from("coach_connections")
    .upsert(
      {
        coach_id:    invitation.coach_id,
        customer_id: acceptingUserId,
        status:      "active",
        accepted_at: new Date().toISOString(),
      },
      { onConflict: "customer_id" },
    );
  if (connErr) return { ok: false, reason: "connection_failed" };

  await admin
    .from("client_invitations")
    .update({
      status:                "accepted",
      accepted_at:           new Date().toISOString(),
      accepted_by_user_id:   acceptingUserId,
    })
    .eq("id", invitation.id);

  return { ok: true, coachId: invitation.coach_id };
}

export async function listCoachInvitations(coachId: string): Promise<ClientInvitation[]> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("client_invitations")
    .select("id, coach_id, invited_email, personal_message, status, token, expires_at, accepted_at, accepted_by_user_id, created_at")
    .eq("coach_id", coachId)
    .order("created_at", { ascending: false })
    .limit(200)
    .returns<ClientInvitation[]>();
  return data ?? [];
}

export async function resendInvitation(
  coachId: string,
  invitationId: string,
): Promise<{ ok: boolean; token?: string; expiresAt?: string; reason?: string }> {
  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("client_invitations")
    .select("id, invited_email, status")
    .eq("id", invitationId)
    .eq("coach_id", coachId)
    .maybeSingle();
  if (!existing) return { ok: false, reason: "not_found" };

  const newToken = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();
  const { error } = await admin
    .from("client_invitations")
    .update({ status: "pending" as ClientInvitationStatus, token: newToken, expires_at: expiresAt })
    .eq("id", invitationId);
  if (error) return { ok: false, reason: "update_failed" };

  return { ok: true, token: newToken, expiresAt };
}
