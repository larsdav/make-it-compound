import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getApiUser } from "@/lib/auth/api-user";
import { writeAuditLog } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { SITE_URL, INVITE_TTL_DAYS } from "@/lib/constants";
import { sendInviteEmail } from "@/lib/email";
import { validateBody } from "@/lib/validate";
import { adminInviteRequestSchema } from "@/schemas/api";
import { rateLimit } from "@/lib/rate-limit";
import { sha256Hex } from "@/lib/crypto";
import { unauthorized, forbidden, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.admin.invite" });

/**
 * POST /api/admin/invite
 * Body: { email: string }
 * Requires the caller to be authenticated and have role='admin' in profiles.
 *
 * Generates a single-use token, inserts an invites row, and returns the
 * accept-invite URL for the admin to share manually.
 */
export async function POST(request: NextRequest) {
  // 1. Verify caller is an admin via their authenticated session
  const user = await getApiUser();
  if (!user) return unauthorized("Not authenticated");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  // Defense-in-depth: require BOTH role='admin' AND the configured
  // ADMIN_EMAIL. Matches /admin/* page-level gating and requireAdmin()
  // in app/(app)/actions.ts.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    return forbidden("Not authorized");
  }

  // Cap invite throughput. Combined with the email-binding check above,
  // this caps the blast radius even if the admin's session is hijacked.
  const rl = rateLimit(`admin-invite:${user.id}`, 20, 60 * 60 * 1000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many invitations. Try again later.");
  }

  // 2. Validate body via shared schema
  const parsed = await validateBody(request, adminInviteRequestSchema);
  if (!parsed.ok) return parsed.response;
  const { email } = parsed.data;
  const firstName     = parsed.data.first_name     ?? null;
  const lastName      = parsed.data.last_name      ?? null;
  const householdSize = parsed.data.household_size ?? null;

  // 3. Generate URL-safe single-use token. We store the SHA-256 hash, not
  // the raw token — a DB or audit-dump leak would otherwise hand the
  // attacker live, redeemable invites. The raw token goes in the email URL
  // only; redeem hashes the URL token and compares against `token` (which
  // stores the hash, despite the column name — matches the same convention
  // used for household_invitations.token).
  const token = randomBytes(32).toString("base64url");
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO invites
           (id, email, token, invited_by, expires_at, first_name, last_name, household_size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        email,
        tokenHash,
        user.id,
        expiresAt,
        firstName,
        lastName,
        householdSize,
      )
      .run();
  } catch (err) {
    log.error("insert_failed", { err });
    return serverError("Could not create invite.");
  }

  // Hash-chained write (raw INSERTs leave row_hash NULL and sit outside the
  // tamper-evident chain — 2026-06-12 audit fix).
  await writeAuditLog(request, {
    userId:   user.id,
    action:   "admin.invite_sent",
    success:  true,
    metadata: { email, first_name: firstName, last_name: lastName },
  });

  const inviteUrl = `${SITE_URL}/auth/accept-invite/${token}`;

  try {
    await sendInviteEmail(email, inviteUrl, firstName);
  } catch (emailErr) {
    // Email failure is non-fatal — admin can still share the link manually
    log.error("email_send_failed", { err: emailErr });
    return NextResponse.json({ inviteUrl, expiresAt, emailSent: false });
  }

  return NextResponse.json({ inviteUrl, expiresAt, emailSent: true });
}
