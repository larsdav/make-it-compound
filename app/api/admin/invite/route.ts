import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/constants";
import { sendInviteEmail } from "@/lib/email";

const INVITE_TTL_DAYS = 14;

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

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  // 2. Validate email
  let email: string;
  try {
    const body = await request.json();
    email = String(body.email ?? "").trim().toLowerCase();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Valid email required" }, { status: 400 });
  }

  // 3. Generate URL-safe single-use token + insert row using service role
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const admin = createAdminClient();
  const { error: insertError } = await admin.from("invites").insert({
    email,
    token,
    invited_by: user.id,
    expires_at: expiresAt,
  });
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  await admin.from("audit_log").insert({
    actor_id: user.id,
    action: "invite_created",
    metadata: { email },
  });

  const inviteUrl = `${SITE_URL}/auth/accept-invite/${token}`;

  try {
    await sendInviteEmail(email, inviteUrl);
  } catch (emailErr) {
    // Email failure is non-fatal — admin can still share the link manually
    console.error("Invite email failed:", emailErr);
    return NextResponse.json({ inviteUrl, expiresAt, emailSent: false });
  }

  return NextResponse.json({ inviteUrl, expiresAt, emailSent: true });
}
