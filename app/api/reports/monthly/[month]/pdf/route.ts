/**
 * GET /api/reports/monthly/[month]/pdf  (month = YYYY-MM)
 *
 * Streams the monthly-report PDF stored in R2 (reports/{userId}/{month}.pdf).
 * The monthly cron only pre-renders PDFs for recently-active users (Browser
 * Rendering is the most expensive per-op CF service, so we don't fire a
 * Chromium render for every user on the 1st). For everyone else this route
 * renders LAZILY on first download from the stored report JSON, caches it to
 * R2, and serves it — so an inactive user who never downloads costs nothing.
 *
 * 404 only when there's no report JSON for that month (predates the feature)
 * or Browser Rendering is unconfigured/fails.
 *
 * REST mirror the mobile app consumes for its PDF download — the web reports
 * page links to the same route.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { r2GetPrivate } from "@/lib/r2-private";
import { reportPdfKey, reportKey, renderAndStoreReportPdf, monthlyReportSchema } from "@/lib/reports/monthly";

function pdfResponse(body: BodyInit, month: string) {
  return new NextResponse(body, {
    headers: {
      "Content-Type":        "application/pdf",
      "Content-Disposition": `attachment; filename="make-it-compound-${month}.pdf"`,
      "Cache-Control":       "private, max-age=86400",
    },
  });
}

export async function GET(
  _req: NextRequest,
  ctx:  { params: Promise<{ month: string }> },
) {
  const { month } = await ctx.params;
  if (!/^\d{4}-\d{2}$/.test(month)) return notFound();

  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Monthly PDF reports are a BASE feature (2026-06-24 product decision — the
  // client-side analytics PDF was already free, so gating only this route was
  // inconsistent). Plus = Ask AI + investing projections + tax CSV export.
  const obj = await r2GetPrivate(env, reportPdfKey(user.id, month));
  if (obj) return pdfResponse(obj.body as unknown as BodyInit, month);

  // Lazy render-on-first-download. Read the stored report JSON; if present,
  // render the PDF now, cache it to R2, and serve the bytes.
  const json = await r2GetPrivate(env, reportKey(user.id, month)).catch(() => null);
  if (!json) return notFound();
  const parsed = monthlyReportSchema.safeParse(await json.json().catch(() => null));
  if (!parsed.success) return notFound();

  const row = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();
  const firstName = (row?.full_name?.split(" ")[0] ?? "there").trim() || "there";

  const pdf = await renderAndStoreReportPdf(env, parsed.data, firstName, user.id, month);
  if (!pdf) return notFound(); // Browser Rendering unconfigured or render failed
  return pdfResponse(pdf as unknown as BodyInit, month);
}
