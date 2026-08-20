/**
 * GET /api/wealth-building
 *
 * Mobile mirror of the web dashboard's WealthBuildingCard. Returns the
 * household's "money moved toward your future" over the last `months`
 * CALENDAR months (current month-to-date + `months − 1` whole months, UTC
 * boundaries) — the saving + investing `flow_role` transfer rollup computed
 * by `getWealthBuildingTotals` (lib/wealth-building), PLUS the declared pre-tax
 * buckets (401(k)/match/HSA) that never appear as transactions and so can never
 * show up in that rollup. The web renders this server-side on the dashboard
 * below-fold with months=1.
 *
 * Query:
 *   • months — window length in calendar months, default 1, clamped to [1, 12].
 *
 * Display-only (no mutation). `totalCents` stays TRANSFERS-ONLY so the existing
 * client contract is unchanged; the pre-tax fields are optional additions and
 * are absent for a household that declared none. A client that renders them
 * should auto-hide on `combinedCents ?? totalCents <= 0`.
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getWealthBuildingTotals, proratePretaxForWindow } from "@/lib/wealth-building";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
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
    // Pre-tax is best-effort and additive — a failure degrades to the
    // transfers-only payload every client already handles.
    const [totals, pretax] = await Promise.all([
      getWealthBuildingTotals(user.id, months, env),
      loadHouseholdPretax(user.id, env)
        .then((p) => (p.hasData ? proratePretaxForWindow(p, months) : null))
        .catch(() => null),
    ]);
    return jsonPrivate({
      savingCents:    totals.savingCents,
      investingCents: totals.investingCents,
      totalCents:     totals.totalCents,
      monthsBack:     months,
      ...(pretax
        ? {
            pretaxOwnCents:   pretax.ownCents,
            pretaxMatchCents: pretax.matchCents,
            combinedCents:    totals.totalCents + pretax.totalCents,
          }
        : {}),
    } satisfies WealthBuildingResponse);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
