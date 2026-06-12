import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getApiUser } from "@/lib/auth/api-user";
import { writeAuditLog } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { SITE_URL, INVITE_TTL_DAYS } from "@/lib/constants";
import { sendInviteEmail } from "@/lib/email";
import { validateBody } from "@/lib/validate";
import { adminInviteResendRequestSchema } from "@/schemas/api";
import { sha256Hex } from "@/lib/crypto";
import { apiError, unauthorized, forbidden, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.admin.invite.resend" });

/**
 * POST /api/admin/invite/resend
 * Body: { id: string }
 * Regenerates the token + expiry for an existing invite and returns the new URL.
 * Only works for un-redeemed invites.
 */
export async function POST(request: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized("Not authenticated");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    return forbidden("Not authorized");
  }

  const parsed = await validateBody(request, adminInviteResendRequestSchema);
  if (!parsed.ok) return parsed.response;
  const { id } = parsed.data;

  const invite = await env.DB_CORE
    .prepare(
      "SELECT id, email, first_name, last_name, redeemed_at " +
      "FROM invites WHERE id = ? LIMIT 1",
    )
    .bind(id)
    .first<{
      id: string;
      email: string;
      first_name: string | null;
      last_name: string | null;
      redeemed_at: string | null;
    }>();
  if (!invite) return notFound("Invite not found");
  if (invite.redeemed_at) return apiError(409, "Invite already redeemed", { code: "already_redeemed" });

  // Store SHA-256 of the token, not the raw value — see app/api/admin/invite
  // for the full rationale. Raw token only leaves this server via the email URL.
  const token = randomBytes(32).toString("base64url");
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const updateRes = await env.DB_CORE
    .prepare("UPDATE invites SET token = ?, expires_at = ? WHERE id = ?")
    .bind(tokenHash, expiresAt, id)
    .run();
  if (!updateRes.success) return serverError("Could not update invite.");

  // Hash-chained write (raw INSERTs leave row_hash NULL and sit outside the
  // tamper-evident chain — 2026-06-12 audit fix).
  await writeAuditLog(request, {
    userId:   user.id,
    action:   "admin.invite_resent",
    success:  true,
    metadata: { email: invite.email, invite_id: id },
  });

  const inviteUrl = `${SITE_URL}/auth/accept-invite/${token}`;

  try {
    await sendInviteEmail(invite.email, inviteUrl, invite.first_name);
  } catch (emailErr) {
    log.error("email_send_failed", { err: emailErr });
    return NextResponse.json({ inviteUrl, expiresAt, email: invite.email, emailSent: false });
  }

  return NextResponse.json({ inviteUrl, expiresAt, email: invite.email, emailSent: true });
}
