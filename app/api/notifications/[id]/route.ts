/**
 * DELETE /api/notifications/[id] — dismiss (soft-delete) one notification.
 *
 * REST mirror of lib/notifications.dismiss. Scoped by user_id so a malicious
 * id is a no-op against another user's row.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized } from "@/lib/api-error";
import { dismiss } from "@/lib/notifications";

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const result = await dismiss(user.id, id);
  return NextResponse.json(result);
}
