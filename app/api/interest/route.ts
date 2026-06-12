/**
 * GET /api/interest — the Interest Paid summary (mobile mirror of
 * /app/interest, 2026-06-12 parity fix). Same shared aggregation
 * (lib/interest/summary.ts) as the web RSC page, so the two surfaces can
 * never disagree. Clients derive presentation (sorting, MoM delta, refi /
 * balance-transfer candidates) from this payload.
 *
 * The page's edit affordances already have REST mirrors of their own:
 * 1098 amounts → PUT /api/tax-inputs, manual APR → POST /api/debts /
 * PATCH /api/debts/[id]. The payoff slider is pure client math.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getInterestSummary } from "@/lib/interest/summary";
import { logger } from "@/lib/log";
import type { InterestSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.interest" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const summary = await getInterestSummary(user.id, env);
    return jsonPrivate(summary satisfies InterestSummaryResponse);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
