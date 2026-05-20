/**
 * DELETE /api/share/{shareId}
 *
 * Revokes a share link. Owner-only — non-owners (including admin) get a
 * 404, not 403, so links can't be enumerated.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";

export async function DELETE(
  _req: NextRequest,
  ctx:  { params: Promise<{ shareId: string }> },
) {
  const { shareId } = await ctx.params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const row = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, revoked_at FROM household_share_links
       WHERE id = ? LIMIT 1`,
    )
    .bind(shareId)
    .first<{ id: string; user_id: string; revoked_at: string | null }>();

  // 404 on non-existent OR not-owner — never disclose which.
  if (!row || row.user_id !== user.id) return notFound();
  if (row.revoked_at) return NextResponse.json({ success: true });

  await env.DB_CORE
    .prepare("UPDATE household_share_links SET revoked_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), shareId)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "share_link.revoked",
    resourceType: "share_link",
    resourceId:   shareId,
    success:      true,
  });

  return NextResponse.json({ success: true });
}
