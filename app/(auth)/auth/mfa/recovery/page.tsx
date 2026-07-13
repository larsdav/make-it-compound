import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import RecoveryForm from "./RecoveryForm";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Use a Recovery Code",
  robots: { index: false, follow: false },
};

export default async function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNextPath(rawNext);
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Already at AAL2 — there's nothing to recover.
  const { data: aalData } = await getAssuranceLevelQuiet(supabase);
  if (aalData?.currentLevel === "aal2") {
    redirect(next);
  }

  // If the user has no enrolled factor we don't need recovery either —
  // they go straight to enrollment.
  if (aalData?.nextLevel !== "aal2") {
    redirect(`/auth/mfa/enroll?next=${encodeURIComponent(next)}`);
  }

  const nextPath = next;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <div className="flex items-center justify-center w-12 h-12 bg-brand-gold/10 rounded-2xl mx-auto mb-6">
          <svg className="w-6 h-6 text-brand-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
          </svg>
        </div>
        <Heading level={2} className="text-center mb-2">
          Use a Recovery Code
        </Heading>
        <p className="text-sm text-gray-600 text-center leading-relaxed mb-8">
          Can&apos;t access your authenticator app? Enter one of the recovery
          codes you saved when you turned on two-factor authentication.
        </p>

        <RecoveryForm next={nextPath} />
      </div>
    </div>
  );
}
