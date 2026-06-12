/**
 * GET /api/analytics/method-lens — current-month spending in the caller's
 * budget method's own terms. Mobile mirror of the /app/analytics lens card;
 * both call computeMethodLens (lib/budget-methods/analytics-lens.ts).
 *
 * `lens: null` for zero-based/custom (their method dashboards already
 * itemize per bucket — deliberate, not an error) and for users without a
 * completed setup. Never runs the AI mapping pass.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { computeMethodLens } from "@/lib/budget-methods/analytics-lens";
import type { MethodLensResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.analytics.method-lens" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const lens = await computeMethodLens(env, user.id);
    const body: MethodLensResponse = { lens };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
