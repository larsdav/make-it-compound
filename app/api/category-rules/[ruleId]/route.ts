/**
 * DELETE /api/category-rules/[ruleId] — mobile parity for the
 * `deleteCategoryRule` Server Action. Household-aware scope + seeded-default
 * tombstoning shared via lib/mutations/category-rules.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey } from "@/lib/household";
import { dbDeleteCategoryRule } from "@/lib/mutations/category-rules";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.category-rules.id" });

const idSchema = z.string().uuid();

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ ruleId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { ruleId } = await params;
  if (!idSchema.safeParse(ruleId).success) return badRequest("Invalid id");

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  let deleted: boolean;
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    deleted = await dbDeleteCategoryRule(core, user.id, householdId, ruleId);
  } catch (err) {
    log.error("delete_failed", { ruleId, err });
    return serverError();
  }
  if (!deleted) return notFound("Rule not found");

  await flushBookmark(core);
  void auditAction({
    userId:       user.id,
    action:       "settings.update",
    resourceType: "category_rule",
    resourceId:   ruleId,
    success:      true,
    metadata:     { op: "delete" },
  });
  return NextResponse.json({ ok: true });
}
