/**
 * PATCH /api/categories/[id]
 *
 * Mobile parity for the `updateCategory` and `archiveCategory` Server
 * Actions in `app/(app)/actions.ts`. Accepts a partial body:
 *
 *   { name?, icon?, color?, isIncome?, archived? }
 *
 * - At least one field must be present (400 otherwise).
 * - `archived: true|false` toggles `is_archived` (the action exposed
 *   this as a separate function; folding it into PATCH keeps the
 *   REST surface tidy).
 * - SQL deliberately duplicates the Server Action's UPDATE shape (including
 *   the household-aware WHERE), and both converge on the same household-aware
 *   cache invalidation.
 *
 * The category itself stays — references from transactions / budgets /
 * recurring_overrides are preserved (matches the action; full deletes
 * are not exposed).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateCategoriesForUser, invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { invalidateDashboardAggCaches } from "@/lib/dashboard-agg-cache";
import { getHouseholdKey } from "@/lib/household";
import { FLOW_ROLES, transferKindForFlowRole } from "@/lib/categories/flow-role";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.categories.id" });

const idSchema = z.string().uuid();

const patchSchema = z.object({
  name:     z.string().min(1).max(80).optional(),
  icon:     z.string().max(40).nullable().optional(),
  color:    z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  isIncome: z.boolean().optional(),
  archived: z.boolean().optional(),
  /** Cash-flow axis — mirrors the web updateCategory action. 'interest'/'reward'
   *  are accepted as passthrough so editing a system category doesn't
   *  reclassify it. */
  kind:     z.enum(["expense", "income", "transfer", "interest", "reward"]).optional(),
  flowRole: z.enum(FLOW_ROLES).nullable().optional(),
}).refine(
  (v) => Object.values(v).some((x) => x !== undefined),
  { message: "At least one field is required" },
);

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ categoryId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { categoryId: rawId } = await params;
  if (!idSchema.safeParse(rawId).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const data = parsed.data;

  const sets:     string[] = [];
  const bindings: Array<string | number | null> = [];
  if (data.name     !== undefined) { sets.push("name = ?");        bindings.push(data.name); }
  if (data.icon     !== undefined) { sets.push("icon = ?");        bindings.push(data.icon); }
  if (data.color    !== undefined) { sets.push("color = ?");       bindings.push(data.color); }
  if (data.isIncome !== undefined) { sets.push("is_income = ?");   bindings.push(data.isIncome ? 1 : 0); }
  if (data.archived !== undefined) { sets.push("is_archived = ?"); bindings.push(data.archived ? 1 : 0); }
  // CONTRACT (lib/categories/flow-role): a wealth-building flow_role is an
  // internal move, so force kind='transfer' or savings-rate double-counts it
  // as spending (migration 0060). A flow_role takes precedence over any
  // requested kind; clearing the role (null) leaves kind to the request.
  const impliedKind = transferKindForFlowRole(data.flowRole);
  const kind = impliedKind ?? data.kind;
  if (data.flowRole !== undefined) { sets.push("flow_role = ?"); bindings.push(data.flowRole); }
  if (kind !== undefined) {
    sets.push("kind = ?"); bindings.push(kind);
    // Keep the legacy is_income flag in lockstep — mirrors the web action's
    // resolveCategoryKind — unless the caller set it explicitly.
    if (data.isIncome === undefined) { sets.push("is_income = ?"); bindings.push(kind === "income" ? 1 : 0); }
  }

  const env = await getEnvAsync();
  // Household-aware scope: mirror the web updateCategory/archiveCategory, which
  // let any member edit a household-shared category. A user_id-only WHERE meant
  // a mobile member couldn't touch a category owned by another member — and the
  // 0-rows path below then fired a spurious unauthorized-access anomaly for a
  // legitimate edit.
  const { householdId } = await getHouseholdKey(user.id, env);
  let res;
  try {
    res = await env.DB_CORE
      .prepare(
        `UPDATE categories SET ${sets.join(", ")}
         WHERE id = ? AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(...bindings, rawId, user.id, householdId)
      .run();
  } catch (err) {
    log.error("patch_failed", { categoryId: rawId, err });
    return serverError();
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: rawId, resourceType: "category" });
    return notFound("Category not found");
  }

  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  // A `kind` change alters the transfer-exclusion set baked into the cached
  // dashboard cashflow aggregate (dash-cf / dash-prevagg); the categories-cache
  // bust above does NOT cover those keys. Bust them when kind is written so the
  // dashboard hero can't show stale (mis-classified) numbers. Mirrors the web
  // updateCategory action. (Mobile relies on TTL for most caches, but this one
  // produces visibly-wrong money, so bust eagerly here too.)
  if (kind !== undefined) {
    await invalidateDashboardAggCaches(user.id, env);
  }
  void auditAction({
    userId:       user.id,
    action:       "settings.update",
    resourceType: "category",
    resourceId:   rawId,
    success:      true,
    metadata:     {
      op:     data.archived !== undefined ? (data.archived ? "archive" : "unarchive") : "update",
      fields: sets.map((s) => s.split(" ")[0]!),
    },
  });
  return NextResponse.json({ ok: true });
}
