import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { monthlyReportSchema } from "@/lib/reports/monthly";
import ReportsList from "./ReportsList";

export const metadata: Metadata = {
  title:  "Monthly Reports",
  robots: { index: false, follow: false },
};

interface ListItem {
  month:       string;
  label:       string;
  headline:    string;
  totalIncome: number;
  totalSpent:  number;
  totalSaved:  number;
  healthScore: number | null;
}

export default async function ReportsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();

  // R2 listing of /reports/{userId}/{YYYY-MM}.json. R2 sorts ascending; we
  // reverse to newest-first.
  const listed = await env.R2.list({ prefix: `reports/${user.id}/`, limit: 24 });
  const objects = (listed.objects ?? []).sort((a, b) => b.key.localeCompare(a.key)).slice(0, 12);

  const settled = await Promise.all(
    objects.map(async (obj) => {
      try {
        const r = await env.R2.get(obj.key);
        if (!r) return null;
        const parsed = monthlyReportSchema.safeParse(await r.json());
        if (!parsed.success) return null;
        const d = parsed.data;
        return {
          month:       d.month,
          label:       d.label,
          headline:    d.headline,
          totalIncome: d.totalIncomeCents,
          totalSpent:  d.totalSpentCents,
          totalSaved:  d.totalSavedCents,
          healthScore: d.healthScore,
        } satisfies ListItem;
      } catch {
        return null;
      }
    }),
  );
  const items = settled.filter((x): x is ListItem => x !== null);

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8">
      <div className="mb-6">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Reports</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Monthly Reports</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Your monthly snapshots, generated on the 1st. Read together as a family.
        </p>
      </div>

      <ReportsList items={items} />
    </div>
  );
}
