/**
 * GET /api/reports/monthly/[month]/pdf  (month = YYYY-MM)
 *
 * Streams the pre-rendered monthly-report PDF stored in R2 by the monthly
 * cron (reports/{userId}/{month}.pdf). 404 if no PDF exists for that month
 * (older reports predate the PDF feature, or the render was skipped/failed).
 *
 * This is the REST mirror the mobile app consumes for its PDF download — the
 * web reports page links to the same route.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { reportPdfKey } from "@/lib/reports/monthly";

export async function GET(
  _req: NextRequest,
  ctx:  { params: Promise<{ month: string }> },
) {
  const { month } = await ctx.params;
  if (!/^\d{4}-\d{2}$/.test(month)) return notFound();

  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const obj = await env.R2.get(reportPdfKey(user.id, month));
  if (!obj) return notFound();

  return new NextResponse(obj.body as unknown as BodyInit, {
    headers: {
      "Content-Type":        "application/pdf",
      "Content-Disposition": `attachment; filename="make-it-compound-${month}.pdf"`,
      "Cache-Control":       "private, max-age=86400",
    },
  });
}
