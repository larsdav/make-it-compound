/**
 * GET /api/budget-method — the consumer's own "Budget method" settings card
 * (Sprint 5): resolved method + display copy, when setup completed, whether
 * the client may change it themselves (no coach, or coach allows client
 * choice), and the coach's name for the coach-managed message.
 *
 * Mirrors what /app/settings/budget-method renders server-side, so the
 * mobile app can build the same screen.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetView } from "@/lib/budget-methods/household";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import type { BudgetMethodSettingsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.budget-method" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): the settings card shows the BUDGET
    // OWNER's method; the resolver already forces allowClientChoice=false
    // for partners.
    const view = await getBudgetView(env, user.id);
    const [resolved, setup, connection] = await Promise.all([
      resolveClientBudgetMethodDetailed(env, user.id),
      dbGetBudgetSetup(env.DB_CORE, view.budgetOwnerId),
      env.DB_CORE
        .prepare(
          `SELECT p.full_name FROM coach_connections cc
           LEFT JOIN profiles p ON p.id = cc.coach_id
           WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
        )
        .bind(view.budgetOwnerId)
        .first<{ full_name: string | null }>(),
    ]);

    const method = setup?.budgetMethod ?? resolved.method;
    const body: BudgetMethodSettingsResponse = {
      method,
      methodName:        method ? BUDGET_METHOD_INFO[method].name : null,
      methodDescription: method ? BUDGET_METHOD_INFO[method].description : null,
      setupCompletedAt:  setup?.completedAt ?? null,
      allowClientChoice: resolved.allowClientChoice,
      coachName:         connection?.full_name ?? null,
      isSharedBudget:        view.isPartnerView,
      sharedBudgetOwnerName: view.ownerName,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
