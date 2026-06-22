/**
 * PATCH  /api/notifications/[id] — mark one notification read. Body: { read: true }.
 * DELETE /api/notifications/[id] — dismiss (soft-delete) one notification.
 *
 * REST mirror of lib/notifications.markRead / lib/notifications.dismiss. Both
 * are scoped by user_id so a malicious id is a no-op against another user's
 * row. The mobile client calls PATCH on this item route (the web bell uses the
 * collection route's PATCH /api/notifications with { id }); both reach markRead.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized } from "@/lib/api-error";
import { dismiss, markRead } from "@/lib/notifications";

export async function PATCH(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const result = await markRead(user.id, id);
  return NextResponse.json(result);
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const result = await dismiss(user.id, id);
  return NextResponse.json(result);
}
