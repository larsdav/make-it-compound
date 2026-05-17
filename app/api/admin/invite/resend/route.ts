import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/constants";
import { sendInviteEmail } from "@/lib/email";

const INVITE_TTL_DAYS = 14;

/**
 * POST /api/admin/invite/resend
 * Body: { id: string }
 * Regenerates the token + expiry for an existing invite and returns the new URL.
 * Only works for un-redeemed invites.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single();
  if (profile?.role !== "admin")
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });

  let id: string;
  try {
    const body = await request.json();
    id = String(body.id ?? "").trim();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const admin = createAdminClient();

  // Fetch the invite — must exist and be un-redeemed
  const { data: invite, error: fetchError } = await admin
    .from("invites")
    .select("id, email, first_name, last_name, redeemed_at")
    .eq("id", id)
    .single();

  if (fetchError || !invite)
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  if (invite.redeemed_at)
    return NextResponse.json({ error: "Invite already redeemed" }, { status: 409 });

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const { error: updateError } = await admin
    .from("invites")
    .update({ token, expires_at: expiresAt })
    .eq("id", id);

  if (updateError)
    return NextResponse.json({ error: updateError.message }, { status: 500 });

  await admin.from("audit_log").insert({
    actor_id: user.id,
    action: "invite_resent",
    metadata: { email: invite.email, invite_id: id },
  });

  const inviteUrl = `${SITE_URL}/auth/accept-invite/${token}`;

  try {
    await sendInviteEmail(invite.email, inviteUrl, invite.first_name);
  } catch (emailErr) {
    console.error("[invite/resend] email send failed:", emailErr instanceof Error ? emailErr.message : "unknown error");
    return NextResponse.json({ inviteUrl, expiresAt, email: invite.email, emailSent: false });
  }

  return NextResponse.json({ inviteUrl, expiresAt, email: invite.email, emailSent: true });
}
