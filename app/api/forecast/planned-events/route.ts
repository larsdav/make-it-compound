/**
 * POST /api/forecast/planned-events — mobile mirror of the web
 * `createPlannedEvent` Server Action (app/(app)/app/forecast/actions.ts).
 * Both enforce the same validation (shared `plannedEventCreateSchema`) and
 * the same 100-event cap via lib/mutations/planned-events.ts.
 *
 * Body: { kind: "expense"|"income", label, amountCents, occursOn (YYYY-MM-DD),
 *         recurrence?: "none"|"monthly", note? }
 * Returns: { id } (shape: plannedEventCreateResponseSchema).
 *
 * Stable error code: `event_cap_reached` (409) at the planned-event ceiling.
 * The events themselves ride the GET /api/forecast payload — there is no
 * separate list route.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import {
  PLANNED_EVENT_CAP,
  plannedEventCreateSchema,
  dbCreatePlannedEvent,
} from "@/lib/mutations";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { PlannedEventCreateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.forecast.planned-events" });

export async function POST(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = plannedEventCreateSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.issues);

  try {
    const env = await getEnvAsync();
    const result = await dbCreatePlannedEvent(user.id, env, parsed.data);
    if (!result.ok) {
      return apiError(
        409,
        `You can have at most ${PLANNED_EVENT_CAP} planned events. Delete one to add another.`,
        { code: "event_cap_reached" },
      );
    }

    void auditAction({
      userId:       user.id,
      action:       "planned_event.create",
      resourceType: "planned_event",
      resourceId:   result.id,
      success:      true,
      metadata:     {
        kind:         parsed.data.kind,
        label:        parsed.data.label,
        amount_cents: parsed.data.amountCents,
        occurs_on:    parsed.data.occursOn,
        recurrence:   parsed.data.recurrence,
      },
    });

    return NextResponse.json({ id: result.id } satisfies PlannedEventCreateResponse);
  } catch (err) {
    log.error("create_failed", { userId: user.id, err });
    return serverError();
  }
}
