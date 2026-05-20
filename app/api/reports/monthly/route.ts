/**
 * GET /api/reports/monthly?limit=<n>
 *
 * Lists up to N (max 12) monthly reports for the caller, newest first.
 * Pulls headline + key stats from R2 — full details fetched on demand
 * via /api/reports/monthly/[month].
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { monthlyReportSchema, reportKey } from "@/lib/reports/monthly";

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(12).default(6),
});

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  const limit  = parsed.success ? parsed.data.limit : 6;

  const env = await getEnvAsync();

  // R2 list under the user's prefix. Returns newest-first by lexical sort
  // because monthKey is YYYY-MM.
  const listed = await env.R2.list({
    prefix: `reports/${user.id}/`,
    limit:  limit * 2, // small over-fetch in case some keys can't parse
  });

  const sorted = (listed.objects ?? []).sort((a, b) => b.key.localeCompare(a.key)).slice(0, limit);

  const reports = [];
  for (const obj of sorted) {
    try {
      const r = await env.R2.get(obj.key);
      if (!r) continue;
      const json = await r.json();
      const parsedReport = monthlyReportSchema.safeParse(json);
      if (!parsedReport.success) continue;
      const data = parsedReport.data;
      reports.push({
        month:       data.month,
        label:       data.label,
        headline:    data.headline,
        totalIncome: data.totalIncomeCents,
        totalSpent:  data.totalSpentCents,
        totalSaved:  data.totalSavedCents,
        healthScore: data.healthScore,
        r2Key:       obj.key,
      });
    } catch {
      // Skip malformed objects rather than failing the list.
    }
  }

  // Ensure r2Key matches the canonical computed key (defensive).
  return NextResponse.json({
    reports: reports.map((r) => ({ ...r, r2Key: reportKey(user.id, r.month) })),
  });
}
