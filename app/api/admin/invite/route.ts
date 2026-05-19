import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { SITE_URL, INVITE_TTL_DAYS } from "@/lib/constants";
import { sendInviteEmail } from "@/lib/email";
import { validateBody } from "@/lib/validate";
import { adminInviteRequestSchema } from "@/schemas/api";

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
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  // 2. Validate body via shared schema
  const parsed = await validateBody(request, adminInviteRequestSchema);
  if (!parsed.ok) return parsed.response;
  const { email } = parsed.data;
  const firstName     = parsed.data.first_name     ?? null;
  const lastName      = parsed.data.last_name      ?? null;
  const householdSize = parsed.data.household_size ?? null;

  // 3. Generate URL-safe single-use token + insert row using service role
  const token = randomBytes(32).toString("base64url");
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
        token,
        user.id,
        expiresAt,
        firstName,
        lastName,
        householdSize,
      )
      .run();
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "insert failed" },
      { status: 500 },
    );
  }

  await env.DB_AUDIT
    .prepare(
      `INSERT INTO audit_log (id, user_id, action, metadata)
       VALUES (?, ?, 'invite_created', ?)`,
    )
    .bind(
      crypto.randomUUID(),
      user.id,
      JSON.stringify({ email, first_name: firstName, last_name: lastName }),
    )
    .run();

  const inviteUrl = `${SITE_URL}/auth/accept-invite/${token}`;

  try {
    await sendInviteEmail(email, inviteUrl, firstName);
  } catch (emailErr) {
    // Email failure is non-fatal — admin can still share the link manually
    console.error("[invite] email send failed:", emailErr instanceof Error ? emailErr.message : "unknown error");
    return NextResponse.json({ inviteUrl, expiresAt, emailSent: false });
  }

  return NextResponse.json({ inviteUrl, expiresAt, emailSent: true });
}
