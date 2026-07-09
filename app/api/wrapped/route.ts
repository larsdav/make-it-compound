/**
 * GET /api/wrapped?year=YYYY — Compound Wrapped data (growth WS-14). REST
 * mirror of the /app/wrapped page's aggregation so the mobile Wrapped screen
 * backs the native screen (mobile/app/(app)/wrapped.tsx). Defaults to
 * currentWrappedYear (the previous year through January, matching the web
 * page); older years work but aren't linked anywhere.
 */

import { NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { computeAnnualWrapped, currentWrappedYear } from "@/lib/reports/annual";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import type { AnnualWrappedResponse } from "@/schemas/api/responses";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.wrapped" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const currentYear = new Date().getUTCFullYear();
  const raw = req.nextUrl.searchParams.get("year");
  // Default matches the web page: the PREVIOUS year through January (your
  // "2026 Wrapped" shouldn't vanish at midnight on New Year's).
  const year = raw ? Number(raw) : currentWrappedYear();
  if (!Number.isInteger(year) || year < 2020 || year > currentYear) {
    return badRequest("Invalid year");
  }

  try {
    const env = await getEnvAsync();
    const wrapped = await computeAnnualWrapped(env, user.id, year);
    return NextResponse.json(wrapped satisfies AnnualWrappedResponse);
  } catch (err) {
    log.error("wrapped_compute_failed", { userId: user.id, year, err });
    return serverError();
  }
}
