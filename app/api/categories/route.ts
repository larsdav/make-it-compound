/**
 * /api/categories
 *
 *   GET  — list the user's categories (active by default; pass
 *          ?includeArchived=1 to include archived ones)
 *   POST — create a new category
 *
 * Categories belong to a user; the seed set is created during
 * onboarding. Per-category settings (tax line, kind, icon) live on the
 * row itself, not in a separate config.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { invalidateCategoriesForUser, invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { getHouseholdKey } from "@/lib/household";
import { FLOW_ROLES, transferKindForFlowRole } from "@/lib/categories/flow-role";
import { logger } from "@/lib/log";
import type { CategoryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.categories" });

interface CategoryRow {
  id:           string;
  name:         string;
  icon:         string | null;
  color:        string | null;
  is_income:    number;
  kind:         string;
  flow_role:    string | null;
  tax_line:     string | null;
  is_archived:  number;
  created_at:   string;
}

function serialize(c: CategoryRow): CategoryResponse {
  return {
    id:         c.id,
    name:       c.name,
    icon:       c.icon,
    color:      c.color,
    isIncome:   c.is_income === 1,
    kind:       c.kind,
    flowRole:   c.flow_role,
    taxLine:    c.tax_line,
    // The categories table tracks archival as an is_archived flag, not a
    // timestamp (unlike goals). The shared contract exposes archivedAt as a
    // nullable string used purely as a presence signal; surface created_at
    // when archived so `!archivedAt` checks work, null otherwise.
    archivedAt: c.is_archived === 1 ? c.created_at : null,
    createdAt:  c.created_at,
  };
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const includeArchived = url.searchParams.get("includeArchived") === "1";

  const env = await getEnvAsync();
  // Fetch household_id so we can return household-shared categories, matching
  // the scope used by the web Server Action and the POST handler below.
  const { householdId } = await getHouseholdKey(user.id, env);
  const archivedFilter = includeArchived ? "" : " AND is_archived = 0";
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color, is_income, kind, flow_role, tax_line, is_archived, created_at
         FROM categories
         WHERE (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))${archivedFilter}
         ORDER BY name COLLATE NOCASE`,
      )
      .bind(user.id, householdId ?? null)
      .all<CategoryRow>();
    return jsonPrivate({ categories: (res.results ?? []).map(serialize) });
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const createSchema = z.object({
  name:     z.string().min(1).max(80),
  icon:     z.string().max(40).optional(),
  color:    z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  isIncome: z.boolean().optional(),
  kind:     z.enum(["expense", "income", "transfer", "interest"]).optional(),
  flowRole: z.enum(FLOW_ROLES).nullable().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const c = parsed.data;

  const id = crypto.randomUUID();
  const env = await getEnvAsync();
  // Household-shared categories: mirror the web createCategory Server Action,
  // which stamps household_id so the new category is visible to every member.
  // Without it, a mobile-created category never appeared for the rest of the
  // household — a web↔mobile parity gap.
  const { householdId } = await getHouseholdKey(user.id, env);
  // CONTRACT (lib/categories/flow-role): a wealth-building flow_role is an
  // internal move, so it forces kind='transfer' regardless of the requested
  // kind — otherwise savings-rate double-counts it as spending (migration 0060).
  const kind = transferKindForFlowRole(c.flowRole)
    ?? c.kind
    ?? (c.isIncome ? "income" : "expense");
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO categories (id, user_id, household_id, name, icon, color, is_income, kind, flow_role)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, user.id, householdId, c.name, c.icon ?? null, c.color ?? null,
        // Derive is_income from the RESOLVED kind — keeps the two columns in
        // lockstep, matching the web createCategory action (resolveCategoryKind)
        // and the PATCH mirror. Binding the RAW isIncome flag could persist a
        // row whose kind and is_income disagree (e.g. a mobile-created
        // { kind:"income" } category with no isIncome flag), which the money-
        // classification aggregates that read is_income would then misclassify.
        kind === "income" ? 1 : 0,
        kind,
        c.flowRole ?? null,
      )
      .run();
  } catch (err) {
    log.error("post_failed", { userId: user.id, name: c.name, err });
    return serverError();
  }

  // Bust every member's per-user category cache when household-shared, else
  // just the creator's — matches the web Server Action.
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  void auditAction({
    userId: user.id, action: "settings.update", resourceType: "category", resourceId: id, success: true,
    metadata: { op: "create", name: c.name },
  });
  return NextResponse.json({ id }, { status: 201 });
}
