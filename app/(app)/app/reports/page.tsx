import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { listMonthlyReports } from "@/lib/reports/monthly";
import { getFreedomSnapshot } from "@/lib/freedom-inputs";
import ReportsList from "./ReportsList";
import FreedomHeroCard from "@/components/app/FreedomHeroCard";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

export const metadata: Metadata = {
  title:  "Monthly Reports",
  robots: { index: false, follow: false },
};

export default async function ReportsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const snapshot = await getFreedomSnapshot(user.id, env);

  // Gross (true) savings rate, carried on the snapshot — the FI contribution and
  // this badge are sourced from the SAME gross-savings breakdown inside
  // getFreedomSnapshot, so the rate and the FI date can never contradict.
  const savingsRatePct = snapshot.savingsRatePct;

  // At-a-glance list of /reports/{userId}/{YYYY-MM}.json, newest first, each
  // flagged with whether a rendered PDF is available for download. Shared with
  // the mobile REST mirror (GET /api/reports/monthly) via listMonthlyReports.
  const items = await listMonthlyReports(user.id, env);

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
