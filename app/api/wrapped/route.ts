/**
 * GET /api/wrapped?year=YYYY — Compound Wrapped data (growth WS-14). REST
 * mirror of the /app/wrapped page's aggregation so the mobile Wrapped screen
 * can ship without server work (see mobile/docs/session-handoff.md). Defaults
 * to the current UTC year; only the current and previous year are served
 * (older years work but aren't linked anywhere).
 */

import { NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { computeAnnualWrapped } from "@/lib/reports/annual";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.wrapped" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const currentYear = new Date().getUTCFullYear();
  const raw = req.nextUrl.searchParams.get("year");
  const year = raw ? Number(raw) : currentYear;
  if (!Number.isInteger(year) || year < 2020 || year > currentYear) {
    return badRequest("Invalid year");
  }

  try {
    const env = await getEnvAsync();
    const wrapped = await computeAnnualWrapped(env, user.id, year);
    return NextResponse.json(wrapped);
  } catch (err) {
    log.error("wrapped_compute_failed", { userId: user.id, year, err });
    return serverError();
  }
}
