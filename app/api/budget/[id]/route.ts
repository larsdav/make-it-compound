/**
 * PATCH  /api/budget/[id] — `{ rollover: boolean }`: enable/disable
 *         month-to-month carry for one envelope. Mobile parity for
 *         `toggleBudgetRollover` in app/(app)/_actions/budget.ts (same
 *         household-scoped UPDATE).
 * DELETE /api/budget/[id]
 *
 * Mobile parity for `deleteBudget` in app/(app)/actions.ts.
 * Removes a single budget row in household scope.
 *
 * Note: PUT /api/budget upserts by (user_id, category_id, month) so this
 * endpoint is rarely needed — setting amount_cents to 0 via PUT is
 * usually preferable to a hard delete. Provided for parity.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.budget.id" });

const idSchema = z.string().uuid();

const patchSchema = z.object({ rollover: z.boolean() });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  let res;
  try {
    res = await env.DB_CORE
      .prepare(`UPDATE budgets SET rollover = ? WHERE id = ? AND ${scope.sql}`)
      .bind(parsed.data.rollover ? 1 : 0, id, ...scope.binds)
      .run();
  } catch (err) {
    log.error("patch_failed", { err });
    return serverError();
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "budget" });
    return notFound("Budget not found");
  }
  void auditAction({
    userId:       user.id,
    action:       "budget.rollover_toggled",
    resourceType: "budget",
    resourceId:   id,
    success:      true,
    metadata:     { rollover: parsed.data.rollover },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  let res;
  try {
    res = await env.DB_CORE
      .prepare(`DELETE FROM budgets WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
  } catch (err) {
    log.error("delete_failed", { err });
    return serverError();
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "budget" });
    return notFound("Budget not found");
  }
  void auditAction({
    userId:       user.id,
    action:       "budget.delete",
    resourceType: "budget",
    resourceId:   id,
    success:      true,
  });
  return NextResponse.json({ ok: true });
}
