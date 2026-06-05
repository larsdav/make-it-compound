/**
 * GET /api/auth/cf-access-signin?next=<path>
 *
 * Trades a Cloudflare Access JWT (already verified by CF at the network
 * edge) for a Supabase session — so once you're past the Access prompt
 * on dev.makeitcompound.com, you don't ALSO have to do the Supabase
 * magic-link round trip.
 *
 * Flow:
 *   1. Verify the CF Access JWT against the team JWKS (zero trust — we
 *      can't trust the email header alone).
 *   2. Look up the Supabase user by email; create them with email_confirm
 *      if missing.
 *   3. Generate a magic link via the admin SDK and redirect the browser
 *      to it. Supabase's /verify endpoint sets the session cookies +
 *      redirects to /auth/callback?next=<path>, same exit as a normal
 *      magic-link sign-in.
 *
 * Only meaningful on dev (where CF Access fronts the worker). On prod
 * the JWT will be missing or won't validate against a dev-only AUD, so
 * the route just bounces the user back to /auth/sign-in.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/auth/admin";
import { verifyCfAccessJwt } from "@/lib/auth/cf-access";
import { safeNextPath } from "@/lib/auth/safe-next";

export async function GET(req: NextRequest) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin;
  // Shared hardened validator — rejects the `//host` / `/\host` forms the old
  // local regex let through (not exploitable here, but defense-in-depth + one
  // source of truth for every auth redirect).
  const next = safeNextPath(req.nextUrl.searchParams.get("next"));

  const jwt = req.headers.get("cf-access-jwt-assertion");
  const claims = await verifyCfAccessJwt(jwt);
  if (!claims?.email) {
    // No valid Access JWT — fall back to the normal sign-in page.
    return NextResponse.redirect(new URL(`/auth/sign-in?next=${encodeURIComponent(next)}`, siteUrl));
  }

  const admin = createAdminClient();

  // Find-or-create the Supabase user. listUsers paginates; for dev (small
  // user set) the first page is enough. If the team ever grows past one
  // page (~50 default), switch to admin.auth.admin.getUserByEmail.
  let existingId: string | null = null;
  try {
    const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    existingId = data.users.find((u) => u.email?.toLowerCase() === claims.email.toLowerCase())?.id ?? null;
  } catch {
    // If listUsers fails, fall through to create — createUser is idempotent-ish
    // (errors if email exists, which we then handle).
  }

  if (!existingId) {
    const { error } = await admin.auth.admin.createUser({
      email:        claims.email,
      email_confirm: true,           // skip the confirmation email
    });
    if (error && !/already (registered|exists)/i.test(error.message)) {
      return NextResponse.redirect(new URL(`/auth/sign-in?error=cf_access_user_create_failed&next=${encodeURIComponent(next)}`, siteUrl));
    }
  }

  // Generate a magic link — Supabase exchanges it for a session via /verify.
  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
    type:  "magiclink",
    email: claims.email,
    options: {
      redirectTo: new URL(`/auth/callback?next=${encodeURIComponent(next)}`, siteUrl).toString(),
    },
  });
  if (linkErr || !link?.properties?.action_link) {
    return NextResponse.redirect(new URL(`/auth/sign-in?error=cf_access_link_failed&next=${encodeURIComponent(next)}`, siteUrl));
  }

  return NextResponse.redirect(link.properties.action_link);
}
