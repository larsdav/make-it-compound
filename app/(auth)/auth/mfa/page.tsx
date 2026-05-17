import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import MfaVerifyForm from "./MfaVerifyForm";

export const metadata: Metadata = {
  title: "Two-factor authentication",
  robots: { index: false, follow: false },
};

export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  // If already at AAL2, nothing to do
  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalData?.currentLevel === "aal2") {
    redirect(next ?? "/app");
  }

  const nextPath = next ?? "/app";

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <div className="flex items-center justify-center w-12 h-12 bg-brand-green/10 rounded-2xl mx-auto mb-6">
          <svg className="w-6 h-6 text-brand-green" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-brand-black text-center mb-2">Two-factor authentication</h1>
        <p className="text-sm text-slate-600 text-center leading-relaxed mb-8">
          Open your authenticator app and enter the 6-digit code for Make It Compound.
        </p>

        <MfaVerifyForm next={nextPath} />
      </div>
    </div>
  );
}
