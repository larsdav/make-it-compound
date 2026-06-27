/**
 * Coach → client invitation flow.
 *
 * client_invitations live in `compound-sessions` D1.
 * coach_connections live in `compound-core` D1.
 * Cross-DB integrity is enforced by application code.
 */

import { randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { sha256Hex } from "@/lib/crypto";
import { enforceClientLimit } from "@/lib/coach/limits";
import { dbGetCoachSettings } from "@/lib/budget-methods/coach-settings";
import { markCoachOnboardingStep } from "@/lib/coach/onboarding";
import { track } from "@/lib/analytics/track";
import type { ClientInvitation } from "@/lib/types/db";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CreateInvitationResult {
  ok: boolean;
  token?: string;
  expiresAt?: string;
  invitationId?: string;
  reason?: string;
  limit?: number;
  active?: number;
  /** Set with reason 'household_partner_of_client' — the existing client
   *  whose household already covers the invited person. */
  existingClientName?: string | null;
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

  const env = await getEnvAsync();

  // Household sharing (Gap 2): never create a SECOND coaching relationship
  // inside one household. If the invited email belongs to a household member
  // whose household already contains an active client of THIS coach, the
  // person is covered through that client — block the duplicate invite.
  const invitedProfile = await env.DB_CORE
    .prepare("SELECT id, household_id FROM profiles WHERE LOWER(email) = ? LIMIT 1")
    .bind(invitedEmail.toLowerCase())
    .first<{ id: string; household_id: string | null }>();
  if (invitedProfile?.household_id) {
    const existingClient = await env.DB_CORE
      .prepare(
        `SELECT p.full_name FROM profiles p
         JOIN coach_connections cc ON cc.customer_id = p.id AND cc.status = 'active'
         WHERE p.household_id = ? AND p.id != ? AND cc.coach_id = ?
         LIMIT 1`,
      )
      .bind(invitedProfile.household_id, invitedProfile.id, coachId)
      .first<{ full_name: string | null }>();
    if (existingClient) {
      return {
        ok: false,
        reason: "household_partner_of_client",
        existingClientName: existingClient.full_name,
      };
    }
  }
  // Store SHA-256 of the token, not the raw value. The raw token leaves this
  // server only via the invitation email URL; redeem hashes the URL token
  // before looking it up. A DB leak therefore cannot be replayed as an invite.
  const token = randomBytes(32).toString("hex");
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();
  const id = crypto.randomUUID();

  // Snapshot the coach's methodology settings at invite time. New clients
  // inherit what the settings said WHEN INVITED — a later default change
  // doesn't retro-apply to outstanding invites (CLAUDE.md no-cascade rule).
  const methodology = await dbGetCoachSettings(env.DB_CORE, coachId);

  try {
    await env.DB_SESSIONS
      .prepare(
        `INSERT INTO client_invitations
           (id, coach_id, invited_email, personal_message, status, token, expires_at,
            budget_method, allow_client_choice)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .bind(
        id, coachId, invitedEmail.toLowerCase(), personalMessage, tokenHash, expiresAt,
        methodology.defaultBudgetMethod, methodology.allowClientChoice ? 1 : 0,
      )
      .run();
  } catch {
    return { ok: false, reason: "insert_failed" };
  }

  track(env, "coach_client_invited", { userId: coachId, coachId });
  return { ok: true, token, expiresAt, invitationId: id };
}

export interface RedeemResult {
  ok: boolean;
  coachId?: string;
  reason?: string;
}

export async function redeemInvitation(
  token: string,
  acceptingUserId: string,
): Promise<RedeemResult> {
  if (!token || !acceptingUserId) return { ok: false, reason: "missing_input" };
  const env = await getEnvAsync();
  const admin = createAdminClient();

  // `client_invitations.token` stores the SHA-256 hash; raw token from URL.
  const tokenHash = await sha256Hex(token);
  const invitation = await env.DB_SESSIONS
    .prepare(
      `SELECT id, coach_id, invited_email, status, expires_at,
              budget_method, allow_client_choice
       FROM client_invitations WHERE token = ? LIMIT 1`,
    )
    .bind(tokenHash)
    .first<{
      id: string;
      coach_id: string;
      invited_email: string;
      status: string;
      expires_at: string;
      budget_method: string | null;
      allow_client_choice: number;
    }>();

  if (!invitation) return { ok: false, reason: "invalid_token" };
  if (invitation.status !== "pending") return { ok: false, reason: invitation.status };
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
    await env.DB_SESSIONS
      .prepare("UPDATE client_invitations SET status = 'expired' WHERE id = ?")
      .bind(invitation.id)
      .run();
    return { ok: false, reason: "expired" };
  }

  // Verify email matches the auth user accepting the invite.
  const { data: { user } } = await admin.auth.admin.getUserById(acceptingUserId);
  if (user?.email?.toLowerCase() !== invitation.invited_email.toLowerCase()) {
    return { ok: false, reason: "email_mismatch" };
  }

  // Re-enforce client limit at redemption time.
  const limit = await enforceClientLimit(invitation.coach_id);
  if (!limit.ok) {
    await env.DB_SESSIONS
      .prepare("UPDATE client_invitations SET status = 'expired' WHERE id = ?")
      .bind(invitation.id)
      .run();
    return { ok: false, reason: "coach_at_limit" };
  }

  // Upsert the active coach_connections row in compound-core.
  // SQLite UPSERT needs an explicit conflict target — the partial unique
  // index `uq_coach_conn_active_customer` is on `customer_id WHERE status='active'`,
  // which can't be used as an ON CONFLICT target. So do read-then-update/insert.
  const now = new Date().toISOString();
  // Pre-configure the client's method from the invite snapshot: when the
  // coach's method wins (allow_client_choice = 0), stamp the connection
  // override so resolution locks the client onto it. When the client may
  // choose, leave the override NULL — the invite's method is only a picker
  // recommendation (read live from coach_settings).
  const invitedMethod =
    invitation.allow_client_choice === 1 ? null : invitation.budget_method;
  try {
    const existing = await env.DB_CORE
      .prepare(
        `SELECT id FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(acceptingUserId)
      .first<{ id: string }>();

    if (existing) {
      await env.DB_CORE
        .prepare(
          `UPDATE coach_connections
           SET coach_id = ?, accepted_at = ?, budget_method = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?`,
        )
        .bind(invitation.coach_id, now, invitedMethod, existing.id)
        .run();
    } else {
      await env.DB_CORE
        .prepare(
          `INSERT INTO coach_connections
             (id, customer_id, coach_id, status, invited_at, accepted_at, budget_method)
           VALUES (?, ?, ?, 'active', ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), acceptingUserId, invitation.coach_id, now, now, invitedMethod)
        .run();
    }
  } catch {
    return { ok: false, reason: "connection_failed" };
  }

  await env.DB_SESSIONS
    .prepare(
      `UPDATE client_invitations
       SET status = 'accepted', accepted_at = ?, accepted_by_user_id = ?
       WHERE id = ?`,
    )
    .bind(now, acceptingUserId, invitation.id)
    .run();

  // First active connection completes the coach's onboarding "invite your
  // first client" step (fire-and-forget; no-op after the first).
  void markCoachOnboardingStep(invitation.coach_id, "first_client_invited");

  track(env, "coach_client_invitation_accepted", {
    userId:  acceptingUserId,
    coachId: invitation.coach_id,
  });
  return { ok: true, coachId: invitation.coach_id };
}

export async function listCoachInvitations(coachId: string): Promise<ClientInvitation[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_SESSIONS
    .prepare(
      // Intentionally omit `token` — it's a hash, but exposing it serves no
      // UI purpose. Resend regenerates a fresh raw token server-side.
      `SELECT id, coach_id, invited_email, personal_message, status,
              expires_at, accepted_at, accepted_by_user_id, created_at
       FROM client_invitations
       WHERE coach_id = ?
       ORDER BY created_at DESC
       LIMIT 200`,
    )
    .bind(coachId)
    .all<ClientInvitation>();
  return results ?? [];
}

export async function resendInvitation(
  coachId: string,
  invitationId: string,
): Promise<{ ok: boolean; token?: string; expiresAt?: string; reason?: string; limit?: number; active?: number }> {
  const env = await getEnvAsync();
  const existing = await env.DB_SESSIONS
    .prepare(
      `SELECT id, invited_email, status FROM client_invitations
       WHERE id = ? AND coach_id = ? LIMIT 1`,
    )
    .bind(invitationId, coachId)
    .first<{ id: string; invited_email: string; status: string }>();
  if (!existing) return { ok: false, reason: "not_found" };

  // Re-check client limit before reactivating the invite. The coach may have
  // hit their cap (or lost their subscription) between the original send and
  // the resend — enforce identically to createCoachInvitation.
  const limitState = await enforceClientLimit(coachId);
  if (!limitState.ok) {
    return { ok: false, reason: limitState.reason, limit: limitState.limit, active: limitState.active };
  }

  const newToken = randomBytes(32).toString("hex");
  const newTokenHash = await sha256Hex(newToken);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();
  try {
    await env.DB_SESSIONS
      .prepare(
        `UPDATE client_invitations
         SET status = 'pending', token = ?, expires_at = ?
         WHERE id = ?`,
      )
      .bind(newTokenHash, expiresAt, invitationId)
      .run();
  } catch {
    return { ok: false, reason: "update_failed" };
  }

  return { ok: true, token: newToken, expiresAt };
}
