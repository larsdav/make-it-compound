/**
 * GET /api/reports/monthly/[month]  (month = YYYY-MM)
 *
 * Returns the full report JSON for the requested month. 404 if no report
 * exists for that month — never confirm existence by leaking timing.
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { r2GetPrivate } from "@/lib/r2-private";
import { monthlyReportSchema, reportKey } from "@/lib/reports/monthly";

export async function GET(
  _req: NextRequest,
  ctx:  { params: Promise<{ month: string }> },
) {
  const { month } = await ctx.params;
  if (!/^\d{4}-\d{2}$/.test(month)) return notFound();

  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // Private bucket, falling back to the legacy pre-segregation location.
  const r = await r2GetPrivate(env, reportKey(user.id, month));
  if (!r) return notFound();

  const json = await r.json();
  const parsed = monthlyReportSchema.safeParse(json);
  if (!parsed.success) return notFound();

  // Monthly reports are immutable once written. The current month gets a
  // short cache (in case the cron re-renders), past months get 24h immutable.
  const currentMonth = new Date().toISOString().slice(0, 7);
  const isCurrent    = month === currentMonth;
  return jsonPrivate(parsed.data, {
    maxAge:               isCurrent ? 600   : 86400,
    staleWhileRevalidate: isCurrent ? 3600  : 604800,
  });
}
