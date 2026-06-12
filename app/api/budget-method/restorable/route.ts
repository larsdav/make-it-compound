/**
 * GET /api/budget-method/restorable — the restore-offer interstitial's data
 * for the mobile app (Sprint 5 / Gap 3): whether the caller's ACTIVE
 * (incomplete) setup has a client-restorable archived predecessor on the
 * same method, plus the pre-built recap line the offer renders.
 *
 * Mirrors what app/(app)/app/onboarding/[method]/restore-offer/page.tsx
 * derives server-side (shared summary builder:
 * lib/budget-methods/restore-summary.ts). The offer only applies mid-change:
 * an active setup that is NOT complete — a completed setup (or none) returns
 * `restorable: null` so the client routes back to the dashboard/picker.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { findRestorableSetup } from "@/lib/budget-methods/method-change";
import { summarizeRestorableSetup } from "@/lib/budget-methods/restore-summary";
import type { BudgetMethodRestorableResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.budget-method.restorable" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const setup = await dbGetBudgetSetup(env.DB_CORE, user.id);

    // Only an in-progress setup can be offered a restore (same guard as the
    // web interstitial: a completed setup redirects to /app).
    if (!setup || setup.completedAt) {
      const body: BudgetMethodRestorableResponse = { method: setup?.budgetMethod ?? null, restorable: null };
      return jsonPrivate(body);
    }

    const restorable = await findRestorableSetup(env.DB_CORE, user.id, setup.budgetMethod);
    if (!restorable) {
      const body: BudgetMethodRestorableResponse = { method: setup.budgetMethod, restorable: null };
      return jsonPrivate(body);
    }

    const { summaryLine, templateWarning } = await summarizeRestorableSetup(
      env, user.id, setup.budgetMethod, restorable,
    );
    const body: BudgetMethodRestorableResponse = {
      method: setup.budgetMethod,
      restorable: {
        archivedSetupId: restorable.id,
        archivedAt:      restorable.archivedAt,
        summaryLine,
        templateWarning,
      },
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
