/**
 * GET    /api/coach/clients/[clientId]/discussion-points — the coach's 🔖
 *        session-prep flags for one client (newest first).
 * PUT    — flag an item (idempotent upsert; body {itemType, itemId, label,
 *        detail?}). Every mutation responds with the refreshed list so the
 *        mobile toggle settles the cache in one round trip.
 * DELETE — un-flag one item (body {itemType, itemId}) or clear the whole
 *        list after a session (body {all: true}).
 *
 * Coach-private workflow data (same stance as session notes / action items):
 * real connection required, admin bypass read-refused. The client has no
 * surface for these — they never appear in any client-scoped response.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { assertCoachAccess } from "@/lib/coach/access";
import { add, clearAll, listForCoach, remove } from "@/lib/coach/discussion-points";
import { unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { DiscussionPointsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.discussion-points" });

async function coachOnly(requesterId: string, clientId: string): Promise<boolean> {
  const access = await assertCoachAccess(requesterId, clientId);
  return access.ok && !access.isAdminBypass;
}

const itemRef = {
  itemType: z.enum(["category", "transaction"]),
  itemId:   z.string().trim().min(1).max(128),
};

const putSchema = z.object({
  ...itemRef,
  label:  z.string().trim().min(1).max(140),
  detail: z.string().trim().max(200).optional().nullable(),
});

const deleteSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object(itemRef),
]);

async function listResponse(coachId: string, clientId: string) {
  const points = await listForCoach(coachId, clientId);
  return NextResponse.json({ points } satisfies DiscussionPointsResponse);
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  try {
    return await listResponse(user.id, clientId);
  } catch (err) {
    log.error("list_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    const res = await add({
      coachId:  user.id,
      clientId,
      itemType: parsed.data.itemType,
      itemId:   parsed.data.itemId,
      label:    parsed.data.label,
      detail:   parsed.data.detail ?? null,
    });
    if (!res.ok) return badRequest(res.error);
    return await listResponse(user.id, clientId);
  } catch (err) {
    log.error("add_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!(await coachOnly(user.id, clientId))) return notFound();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    if ("all" in parsed.data) {
      await clearAll(user.id, clientId);
    } else {
      await remove(user.id, clientId, parsed.data.itemType, parsed.data.itemId);
    }
    return await listResponse(user.id, clientId);
  } catch (err) {
    log.error("delete_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
