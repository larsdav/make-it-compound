/**
 * DELETE /api/forecast/planned-events/[id] — mobile mirror of the web
 * `deletePlannedEvent` Server Action (app/(app)/app/forecast/actions.ts).
 * Shared SQL: lib/mutations/planned-events.dbDeletePlannedEvent — scoped
 * `user_id = ? OR household_id = ?` so household members can delete each
 * other's planned events (same shared-resource pattern as goals).
 *
 * Returns { ok: true } (shape: plannedEventDeleteResponseSchema); 404
 * `not_found` when no row matched the caller's scope.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { dbDeletePlannedEvent } from "@/lib/mutations";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { PlannedEventDeleteResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.forecast.planned-events.item" });

const idSchema = z.string().uuid();

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  try {
    const env = await getEnvAsync();
    const result = await dbDeletePlannedEvent(user.id, env, id);
    if (!result.ok) return notFound();

    void auditAction({
      userId:       user.id,
      action:       "planned_event.delete",
      resourceType: "planned_event",
      resourceId:   id,
      success:      true,
      metadata:     result.event
        ? { kind: result.event.kind, label: result.event.label, amount_cents: result.event.amount_cents }
        : undefined,
    });

    return NextResponse.json({ ok: true as const } satisfies PlannedEventDeleteResponse);
  } catch (err) {
    log.error("delete_failed", { userId: user.id, err });
    return serverError();
  }
}
