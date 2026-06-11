/**
 * PATCH /api/action-items/[id] — the client flips their own item
 * open<->done (mobile mirror of clientSetActionItemStatus; the lib scopes
 * by client_id, so a foreign id is a no-op).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { setStatusByClient } from "@/lib/coach/action-items";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.action-items.item" });

const patchSchema = z.object({ status: z.enum(["open", "done"]) });

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  try {
    await setStatusByClient(user.id, id, parsed.data.status);
    void auditAction({
      userId:       user.id,
      action:       parsed.data.status === "done" ? "client.action_item.completed" : "client.action_item.reopened",
      resourceType: "coach_action_item",
      resourceId:   id,
      success:      true,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("patch_failed", { userId: user.id, itemId: id, err });
    return serverError();
  }
}
