import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import MfaEnrollForm from "./MfaEnrollForm";

export const metadata: Metadata = {
  title: "Set up two-factor authentication",
  robots: { index: false, follow: false },
};

export default async function MfaEnrollPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNextPath(rawNext);
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  // If already AAL2, skip
  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalData?.currentLevel === "aal2") {
    redirect(next);
  }

  // If a verified factor exists but session is AAL1, send to verify instead
  if (aalData?.nextLevel === "aal2") {
    redirect(`/auth/mfa?next=${encodeURIComponent(next)}`);
  }

  const nextPath = next;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <div className="flex items-center justify-center w-12 h-12 bg-brand-gold/10 rounded-2xl mx-auto mb-6">
          <svg className="w-6 h-6 text-brand-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-brand-black text-center mb-2">Secure your account</h1>
        <p className="text-sm text-slate-600 text-center leading-relaxed mb-8">
          Your portal contains sensitive financial data. Set up an authenticator app to add a second layer of protection.
        </p>

        <MfaEnrollForm next={nextPath} />
      </div>
    </div>
  );
}
