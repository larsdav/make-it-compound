import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { COHORT_LABELS, type CohortKey } from "@/lib/coach/cohorts";
import OutreachClient from "./OutreachClient";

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
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">
          Outreach
        </h1>
        <p className="text-sm text-slate-500 mt-2 max-w-2xl leading-relaxed">
          Send one personalized check-in to a cohort of clients. AI rewrites your draft
          using each client&apos;s context so 30 clients don&apos;t get an obvious form letter.
          One bulk send per day — use individual nudges for follow-ups.
        </p>
      </header>
      <OutreachClient cohorts={cohorts} />
    </div>
  );
}
