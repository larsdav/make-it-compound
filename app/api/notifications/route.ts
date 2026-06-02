/**
 * GET   /api/notifications        — recent notifications for the bell (capped).
 * PATCH /api/notifications        — mark read. Body: { id } (one) or {} (all).
 *
 * REST mirror of the server-side surface in lib/notifications.ts. The web app
 * renders the bell server-side; mobile and any other non-Next.js client read
 * the list here. Every helper double-scopes by user_id so a malicious id can
 * only ever touch the caller's own rows.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, badRequest } from "@/lib/api-error";
import { listNotifications, markRead, countUnread } from "@/lib/notifications";
import type { NotificationsResponse } from "@/schemas/api/responses";

export async function GET(): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const [items, unreadCount] = await Promise.all([
    listNotifications(user.id),
    countUnread(user.id),
  ]);

  // Map the server-side (snake_case) rows onto the camelCase contract the
  // mobile client's Notification type expects.
  const notifications = items.map((n) => ({
    id:          n.id,
    type:        n.type,
    title:       n.title,
    body:        n.body,
    actionUrl:   n.action_url,
    metadata:    n.metadata,
    readAt:      n.read_at,
    dismissedAt: n.dismissed_at,
    createdAt:   n.created_at,
  }));

  return NextResponse.json({ notifications, unreadCount } satisfies NotificationsResponse);
}

const patchSchema = z.object({ id: z.string().optional() });

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: z.infer<typeof patchSchema>;
  try {
    body = patchSchema.parse(await request.json().catch(() => ({})));
  } catch {
    return badRequest("Invalid request body");
  }

  const result = await markRead(user.id, body.id);
  return NextResponse.json(result);
}
