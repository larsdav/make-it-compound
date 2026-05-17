import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { invitesRedeemQuerySchema } from "@/schemas/api";

/**
 * Marks an invite as redeemed for the currently-signed-in user.
 * Reached via the magic-link callback's `next` param after a user clicks
 * an invite link in their email.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);

  // Token-shape validation. We redirect on bad input rather than 400ing
  // because this is a navigation endpoint, not an API call.
  const tokenParse = invitesRedeemQuerySchema.safeParse({ token: searchParams.get("token") ?? "" });
  if (!tokenParse.success) {
    return NextResponse.redirect(`${origin}/app`);
  }
  const { token } = tokenParse.data;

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
    .select("id, email, expires_at, redeemed_at, first_name, last_name, household_size, invited_by")
    .eq("token", token)
    .maybeSingle();

  if (
    invite &&
    !invite.redeemed_at &&
    new Date(invite.expires_at) > new Date() &&
    invite.email.toLowerCase() === user.email?.toLowerCase()
  ) {
    const fullName = [invite.first_name, invite.last_name].filter(Boolean).join(" ") || null;

    try {
      await Promise.all([
        admin
          .from("invites")
          .update({ redeemed_at: new Date().toISOString(), redeemed_by: user.id })
          .eq("id", invite.id),
        // Pre-populate profile with data the admin entered at invite time
        admin
          .from("profiles")
          .update({
            ...(fullName              ? { full_name: fullName }                     : {}),
            ...(invite.household_size ? { household_size: invite.household_size }   : {}),
            ...(invite.invited_by     ? { invited_by: invite.invited_by }           : {}),
            status: "active",
          })
          .eq("id", user.id),
      ]);
    } catch {
      // Non-fatal: user is authenticated; redirect to app and let onboarding handle any gaps
    }
  }

  return NextResponse.redirect(`${origin}/app`);
}
