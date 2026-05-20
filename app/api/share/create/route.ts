/**
 * POST /api/share/create
 *
 * Creates a 30-day read-only share link for the authenticated user. Capped
 * at MAX_ACTIVE_LINKS_PER_USER (3) so a user can't spam tokens.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { countActiveLinks, newShareExpiry, MAX_ACTIVE_LINKS_PER_USER } from "@/lib/household-share";
import { track } from "@/lib/analytics/track";

const BodySchema = z.object({
  label: z.string().trim().max(50).optional(),
});

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const body = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();

  const active = await countActiveLinks(user.id, env);
  if (active >= MAX_ACTIVE_LINKS_PER_USER) {
    return apiError(409, `You already have ${MAX_ACTIVE_LINKS_PER_USER} active share links. Revoke one to create another.`, {
      code: "share_limit_reached",
    });
  }

  const id        = crypto.randomUUID();
  const expiresAt = newShareExpiry();
  const label     = body.data.label?.length ? body.data.label : null;

  await env.DB_CORE
    .prepare(
      `INSERT INTO household_share_links (id, user_id, label, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(id, user.id, label, expiresAt)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "share_link.created",
    resourceType: "share_link",
    resourceId:   id,
    success:      true,
    metadata:     { has_label: !!label },
  });

  track(env, "share_link_created", {
    userId:   user.id,
    metadata: { has_label: String(!!label) },
  });

  const origin   = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
  const shareUrl = `${origin}/share/${id}`;

  return NextResponse.json({ shareUrl, expiresAt });
}
