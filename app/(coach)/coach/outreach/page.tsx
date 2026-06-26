import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { COHORT_LABELS, type CohortKey } from "@/lib/coach/cohorts";
import OutreachClient from "./OutreachClient";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

export const metadata: Metadata = {
  title: "Coach · Outreach",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default async function CoachOutreachPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const cohorts = (Object.keys(COHORT_LABELS) as CohortKey[]).map((key) => ({
    key, ...COHORT_LABELS[key],
  }));

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach"
        title="Outreach"
        backHref="/coach"
        backLabel="Coach home"
        description="Send one personalized check-in to a cohort of clients. AI rewrites your draft using each client's context so 30 clients don't get an obvious form letter. One bulk send per day — use individual nudges for follow-ups."
      />
      <OutreachClient cohorts={cohorts} />
    </PageShell>
  );
}
