import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Marks an invite as redeemed for the currently-signed-in user.
 * Reached via the magic-link callback's `next` param after a user clicks
 * an invite link in their email.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const token = searchParams.get("token");
  if (!token) {
    return NextResponse.redirect(`${origin}/app`);
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(`${origin}/auth/sign-in`);
  }

  // Use the service-role client so we can update the invites table
  // without bouncing through the calling user's RLS context.
  const admin = createAdminClient();
  const { data: invite } = await admin
    .from("invites")
    .select("id, email, expires_at, redeemed_at")
    .eq("token", token)
    .maybeSingle();

  if (
    invite &&
    !invite.redeemed_at &&
    new Date(invite.expires_at) > new Date() &&
    invite.email.toLowerCase() === user.email?.toLowerCase()
  ) {
    await admin
      .from("invites")
      .update({ redeemed_at: new Date().toISOString(), redeemed_by: user.id })
      .eq("id", invite.id);
  }

  return NextResponse.redirect(`${origin}/app`);
}
