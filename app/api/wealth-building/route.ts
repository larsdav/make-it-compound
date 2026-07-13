/**
 * GET /api/wealth-building
 *
 * Mobile mirror of the web dashboard's WealthBuildingCard. Returns the
 * household's "money moved toward your future" over the last `months`
 * CALENDAR months (current month-to-date + `months − 1` whole months, UTC
 * boundaries) — the saving + investing `flow_role` transfer rollup computed
 * by `getWealthBuildingTotals` (lib/wealth-building). The web renders this
 * server-side on the dashboard below-fold with months=1.
 *
 * Query:
 *   • months — window length in calendar months, default 1, clamped to [1, 12].
 *
 * Display-only (no mutation). Auto-hide on the client when totalCents <= 0,
 * matching the web card.
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getWealthBuildingTotals } from "@/lib/wealth-building";
import { logger } from "@/lib/log";
import type { WealthBuildingResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.wealth-building" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const monthsRaw = Number(new URL(req.url).searchParams.get("months") ?? "1");
  const months = Number.isFinite(monthsRaw) ? Math.min(12, Math.max(1, Math.trunc(monthsRaw))) : 1;

  const env = await getEnvAsync();
  try {
    const totals = await getWealthBuildingTotals(user.id, months, env);
    return jsonPrivate({
      savingCents:    totals.savingCents,
      investingCents: totals.investingCents,
      totalCents:     totals.totalCents,
      monthsBack:     months,
    } satisfies WealthBuildingResponse);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
