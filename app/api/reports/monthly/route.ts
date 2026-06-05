/**
 * GET /api/reports/monthly?limit=<n>
 *
 * Lists up to N (max 12, default 6) monthly reports for the caller, newest
 * first, as at-a-glance items. Each item carries `hasPdf` so the client can
 * gate a Download button. Full details are fetched on demand via
 * /api/reports/monthly/[month]; the PDF via /api/reports/monthly/[month]/pdf.
 *
 * The web /app/reports page reads R2 directly through the same
 * `listMonthlyReports` helper; this route is the REST mirror the mobile app
 * consumes — so the shape is the shared `MonthlyReportsListResponse`.
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { listMonthlyReports } from "@/lib/reports/monthly";
import type { MonthlyReportsListResponse } from "@/schemas/api/responses";

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(12).default(6),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  const limit  = parsed.success ? parsed.data.limit : 6;

  const env = await getEnvAsync();
  const reports = await listMonthlyReports(user.id, env, limit);

  // Short private cache — the list only changes when the monthly cron writes a
  // new report, so brief staleness is fine and saves repeat R2 listings.
  return jsonPrivate({ reports } satisfies MonthlyReportsListResponse, {
    maxAge:               300,
    staleWhileRevalidate: 3600,
  });
}
