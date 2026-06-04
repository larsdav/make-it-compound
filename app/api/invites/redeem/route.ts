import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";
import { invitesRedeemQuerySchema } from "@/schemas/api";
import { sha256Hex } from "@/lib/crypto";
import { auditAction } from "@/lib/audit";
import { TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal/versions";
import { TERMS_CONTENT_HASH, PRIVACY_CONTENT_HASH } from "@/lib/legal/content";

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
    return NextResponse.redirect(`${origin}/login`);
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

    // Record Terms + Privacy acceptance here. The invite-acceptance form
    // (AcceptInviteForm) requires the TOS checkbox before it sends the
    // magic link, but that checkbox is client-side gating only — redeem is
    // the first authenticated server-side point at which we can durably
    // record the consent the invitee gave. COALESCE preserves any later
    // onboarding-step-0 stamp from overwriting it. Without this, an invited
    // user who never finishes the onboarding wizard would have no recorded
    // acceptance despite having ticked the box.
    const ip =
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;
    const ua = request.headers.get("user-agent")?.slice(0, 512) ?? null;

    try {
      await env.DB_CORE.batch([
        env.DB_CORE
          .prepare("UPDATE invites SET redeemed_at = ?, redeemed_by = ? WHERE id = ?")
          .bind(now, user.id, invite.id),
        env.DB_CORE
          .prepare(
            `UPDATE profiles SET
               full_name            = COALESCE(?, full_name),
               household_size       = COALESCE(?, household_size),
               invited_by           = COALESCE(?, invited_by),
               status               = 'active',
               terms_accepted_at    = COALESCE(terms_accepted_at,    ?),
               terms_version        = COALESCE(terms_version,        ?),
               terms_accepted_ip    = COALESCE(terms_accepted_ip,    ?),
               terms_accepted_ua    = COALESCE(terms_accepted_ua,    ?),
               terms_content_hash   = COALESCE(terms_content_hash,   ?),
               privacy_accepted_at  = COALESCE(privacy_accepted_at,  ?),
               privacy_version      = COALESCE(privacy_version,      ?),
               privacy_accepted_ip  = COALESCE(privacy_accepted_ip,  ?),
               privacy_accepted_ua  = COALESCE(privacy_accepted_ua,  ?),
               privacy_content_hash = COALESCE(privacy_content_hash, ?),
               updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(
            fullName, invite.household_size, invite.invited_by,
            now, TERMS_VERSION, ip, ua, TERMS_CONTENT_HASH,
            now, PRIVACY_VERSION, ip, ua, PRIVACY_CONTENT_HASH,
            user.id,
          ),
      ]);
      // full_name is a cached profile column — bust so the sidebar/header
      // pick it up immediately instead of after the 30s TTL.
      await invalidateProfileCache(env.KV_CACHE, user.id);

      void auditAction({
        userId:       user.id,
        action:       "legal.terms_accepted",
        resourceType: "profile",
        resourceId:   user.id,
        success:      true,
        metadata:     { version: TERMS_VERSION, content_hash: TERMS_CONTENT_HASH, accepted_at: now, ip, ua, surface: "invite_redeem" },
      });
      void auditAction({
        userId:       user.id,
        action:       "legal.privacy_accepted",
        resourceType: "profile",
        resourceId:   user.id,
        success:      true,
        metadata:     { version: PRIVACY_VERSION, content_hash: PRIVACY_CONTENT_HASH, accepted_at: now, ip, ua, surface: "invite_redeem" },
      });
    } catch {
      // Non-fatal: user is authenticated; redirect to app and let onboarding handle any gaps
    }
  }

  return NextResponse.redirect(`${origin}/app`);
}
