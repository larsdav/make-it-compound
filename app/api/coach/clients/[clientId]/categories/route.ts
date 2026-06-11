/**
 * GET /api/coach/clients/[clientId]/categories
 *
 * Read-only coach view of one client's category list — same shape as the
 * client's own GET /api/categories (`categoriesResponseSchema`). Category
 * ids are PER-USER (every user gets their own seeded rows), so the coach's
 * own /api/categories can never resolve a client's category names; this
 * mirror is what the mobile coach budget/transaction screens use, matching
 * the web ClientView's cross-DB name enrichment.
 *
 * Scope: the CLIENT's household read scope (a partner's categories can
 * appear on shared budget rows/transactions). Active categories only —
 * the coach view has no archive management.
 *
 * Gate: real active coach connection only (admin bypass refused, matching
 * the other mobile coach mirrors). Access is logged.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { logger } from "@/lib/log";
import type { CategoriesResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-categories" });

interface CategoryRow {
  id:          string;
  name:        string;
  icon:        string | null;
  color:       string | null;
  is_income:   number;
  kind:        string;
  flow_role:   string | null;
  tax_line:    string | null;
  is_archived: number;
  created_at:  string;
}

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  const env = await getEnvAsync();
  try {
    const scope = await getHouseholdReadScope(clientId, env);
    const sc = householdScopeSql(scope, "user_id");
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color, is_income, kind, flow_role, tax_line, is_archived, created_at
         FROM categories WHERE ${sc.whereClause} AND is_archived = 0
         ORDER BY name`,
      )
      .bind(...sc.binds)
      .all<CategoryRow>();

    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "categories.view",
      metadata:   { route: "api/coach/clients/[clientId]/categories" },
    });

    const body = {
      categories: (res.results ?? []).map((c) => ({
        id:         c.id,
        name:       c.name,
        icon:       c.icon,
        color:      c.color,
        isIncome:   c.is_income === 1,
        kind:       c.kind,
        flowRole:   c.flow_role,
        taxLine:    c.tax_line,
        // Same archivedAt presence-signal convention as GET /api/categories.
        archivedAt: c.is_archived === 1 ? c.created_at : null,
        createdAt:  c.created_at,
      })),
    } satisfies CategoriesResponse;
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}
