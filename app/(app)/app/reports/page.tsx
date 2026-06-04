import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { monthlyReportSchema } from "@/lib/reports/monthly";
import { getFreedomSnapshot } from "@/lib/freedom-inputs";
import { resolveGrossSavings } from "@/lib/savings/rate";
import ReportsList from "./ReportsList";
import FreedomHeroCard from "@/components/app/FreedomHeroCard";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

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
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const [snapshot, gross] = await Promise.all([
    getFreedomSnapshot(user.id, env),
    resolveGrossSavings(user.id, env),
  ]);

  // Gross (true) savings rate from the shared resolver — same 6-month blended
  // window, earmarked transfers, declared gross + take-home that the analytics
  // card uses, so the FI card can't drift from it.
  const savingsRatePct = gross.breakdown.grossRatePct;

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
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Planning"
        title="Monthly Reports"
        description="Your monthly snapshots, generated on the 1st. Read together as a family."
      />

      <FreedomHeroCard
        freedom={snapshot.freedom}
        savingsRatePct={savingsRatePct}
        insufficientData={snapshot.insufficientData}
        recompute={snapshot.recompute}
      />

      <ReportsList items={items} />
    </PageShell>
  );
}
