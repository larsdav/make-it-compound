import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";
import { invitesRedeemQuerySchema } from "@/schemas/api";
import { sha256Hex } from "@/lib/crypto";

interface InviteRow {
  id: string;
  email: string;
  expires_at: string;
  redeemed_at: string | null;
  first_name: string | null;
  last_name: string | null;
  household_size: number | null;
  invited_by: string | null;
}

function isInviteRedeemable(invite: InviteRow | null, userEmail: string | undefined): invite is InviteRow {
  if (!invite) return false;
  if (invite.redeemed_at) return false;
  if (new Date(invite.expires_at) <= new Date()) return false;
  return invite.email.toLowerCase() === userEmail?.toLowerCase();
}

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

  const user = await getApiUser();

  if (!user) {
    return NextResponse.redirect(`${origin}/auth/sign-in`);
  }

  const env = await getEnvAsync();
  // `invites.token` stores the SHA-256 hash; the URL carries the raw value.
  const tokenHash = await sha256Hex(token);
  const invite = await env.DB_CORE
    .prepare(
      `SELECT id, email, expires_at, redeemed_at, first_name, last_name,
              household_size, invited_by
       FROM invites WHERE token = ? LIMIT 1`,
    )
    .bind(tokenHash)
    .first<InviteRow>();

  if (isInviteRedeemable(invite, user.email)) {
    const fullName = [invite.first_name, invite.last_name].filter(Boolean).join(" ") || null;
    const now = new Date().toISOString();

    try {
      await env.DB_CORE.batch([
        env.DB_CORE
          .prepare("UPDATE invites SET redeemed_at = ?, redeemed_by = ? WHERE id = ?")
          .bind(now, user.id, invite.id),
        env.DB_CORE
          .prepare(
            `UPDATE profiles SET
               full_name      = COALESCE(?, full_name),
               household_size = COALESCE(?, household_size),
               invited_by     = COALESCE(?, invited_by),
               status         = 'active',
               updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(fullName, invite.household_size, invite.invited_by, user.id),
      ]);
      // full_name is a cached profile column — bust so the sidebar/header
      // pick it up immediately instead of after the 30s TTL.
      await invalidateProfileCache(env.KV_CACHE, user.id);
    } catch {
      // Non-fatal: user is authenticated; redirect to app and let onboarding handle any gaps
    }
  }

  return NextResponse.redirect(`${origin}/app`);
}
