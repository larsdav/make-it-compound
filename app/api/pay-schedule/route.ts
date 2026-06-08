/**
 * GET    /api/pay-schedule — read the caller's pay schedule (`{ schedule|null }`).
 * PUT    /api/pay-schedule — upsert the caller's single pay schedule.
 * DELETE /api/pay-schedule — remove it.
 *
 * Mobile parity for the `getPaySchedule` / `savePaySchedule` /
 * `deletePaySchedule` Server Actions in app/(app)/actions.ts. Both sides call
 * the same `lib/mutations/pay-schedules` helpers. Response shape is pinned by
 * `payScheduleResponseSchema` in schemas/api/responses.ts (Spec 3, Tier A).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetPaySchedule, dbUpsertPaySchedule, dbDeletePaySchedule } from "@/lib/mutations";
import { payScheduleResponseSchema } from "@/schemas/api/responses";

const log = logger.child({ module: "api.pay-schedule" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const schedule = await dbGetPaySchedule(env.DB_CORE, user.id);
  return jsonPrivate({ schedule } satisfies z.infer<typeof payScheduleResponseSchema>);
}

const bodySchema = z.object({
  frequency:   z.enum(["weekly", "biweekly", "semimonthly", "monthly"]),
  anchorDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "anchorDate must be YYYY-MM-DD"),
  amountCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
});

export async function PUT(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbUpsertPaySchedule(core, user.id, {
      frequency:   parsed.data.frequency,
      anchorDate:  parsed.data.anchorDate,
      amountCents: parsed.data.amountCents ?? null,
    });
  } catch (err) {
    log.error("upsert_failed", { userId: user.id, err });
    return serverError();
  }
  await flushBookmark(core);

  const schedule = await dbGetPaySchedule(core, user.id);
  return NextResponse.json({ schedule } satisfies z.infer<typeof payScheduleResponseSchema>);
}

export async function DELETE() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbDeletePaySchedule(core, user.id);
  } catch (err) {
    log.error("delete_failed", { userId: user.id, err });
    return serverError();
  }
  await flushBookmark(core);
  return NextResponse.json({ schedule: null } satisfies z.infer<typeof payScheduleResponseSchema>);
}
